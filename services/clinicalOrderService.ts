import { ClinicalOrder } from '../types';
import { sapAuthService } from './sapAuthService';

type SapRecord = Record<string, unknown>;

const getSapErrorMessage = (payload: unknown): string | undefined => {
  if (typeof payload === 'string' && payload.trim()) return payload.trim();
  if (!payload || typeof payload !== 'object') return undefined;

  const error = 'error' in payload ? payload.error : payload;
  if (!error || typeof error !== 'object') return undefined;

  const message = 'message' in error ? error.message : undefined;
  if (typeof message === 'string' && message.trim()) return message.trim();
  if (
    message &&
    typeof message === 'object' &&
    'value' in message &&
    typeof message.value === 'string' &&
    message.value.trim()
  ) {
    return message.value.trim();
  }

  const innerError = 'innererror' in error ? error.innererror : undefined;
  if (
    innerError &&
    typeof innerError === 'object' &&
    'errordetails' in innerError &&
    Array.isArray(innerError.errordetails)
  ) {
    const detail = innerError.errordetails.find(
      (item): item is { message: string } =>
        !!item &&
        typeof item === 'object' &&
        'message' in item &&
        typeof item.message === 'string' &&
        !!item.message.trim(),
    );
    if (detail) return detail.message.trim();
  }

  return undefined;
};

const getResponseMessage = (body: string): string | undefined => {
  const trimmedBody = body.trim();
  if (!trimmedBody) return undefined;

  try {
    return getSapErrorMessage(JSON.parse(trimmedBody) as unknown) || trimmedBody;
  } catch {
    return trimmedBody;
  }
};

const getResponsePayload = (body: string): unknown => {
  const trimmedBody = body.trim();
  if (!body) return undefined;

  try {
    return JSON.parse(trimmedBody) as unknown;
  } catch {
    return undefined;
  }
};

const getRecordList = (payload: unknown): SapRecord[] => {
  if (!payload || typeof payload !== 'object') return [];

  const data = payload as { d?: unknown; value?: unknown };
  const d = data.d;
  const records = Array.isArray(d)
    ? d
    : d && typeof d === 'object' && 'results' in d
      ? d.results
      : d
        ? [d]
        : data.value;

  return Array.isArray(records)
    ? records.filter((record): record is SapRecord => !!record && typeof record === 'object')
    : [];
};

const getField = (record: SapRecord, fields: string[]): string => {
  const key = Object.keys(record).find((candidate) =>
    fields.some((field) => candidate.toLowerCase() === field.toLowerCase()),
  );
  const value = key ? record[key] : undefined;
  return value === null || value === undefined ? '' : String(value).trim();
};

const escapeODataValue = (value: string): string => value.replace(/'/g, "''");

const mapType = (value: string): ClinicalOrder['type'] => {
  const normalized = value.toLowerCase();
  if (normalized.includes('radiolog') || normalized.includes('rad')) return 'Radiology';
  if (normalized.includes('admission')) return 'Admission';
  return 'Laboratory';
};

const mapPriority = (value: string): ClinicalOrder['priority'] => {
  const normalized = value.toLowerCase();
  if (normalized.includes('critical') || normalized.includes('saving')) return 'Critical/Saving';
  if (normalized.includes('urgent')) return 'Urgent';
  if (normalized.includes('late')) return 'Late Elective';
  if (normalized.includes('normal')) return 'Normal';
  return 'Routine';
};

const mapStatus = (value: string): ClinicalOrder['status'] => {
  const normalized = value.toLowerCase();
  if (normalized === 'e0001') return 'Saved';
  if (normalized === 'e0002') return 'Signed';
  if (normalized.includes('cancel')) return 'Cancelled';
  if (normalized.includes('execut')) return 'Executed';
  if (normalized.includes('sign')) return 'Signed';
  if (normalized.includes('confirm')) return 'Confirmed';
  if (normalized.includes('request')) return 'Requested';
  if (normalized.includes('save')) return 'Saved';
  return 'Requested';
};

const mapDate = (value: string): string => {
  const compactDate = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactDate) return `${compactDate[1]}-${compactDate[2]}-${compactDate[3]}`;

  const odataDate = value.match(/^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/);
  if (odataDate) {
    const date = new Date(Number(odataDate[1]));
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  }

  return value;
};

const mapClinicalOrders = (records: SapRecord[]): ClinicalOrder[] => {
  const groupedOrders = new Map<string, ClinicalOrder>();

  records.forEach((record, index) => {
    const id = getField(record, ['ClinicalOrderId', 'OrderId', 'OrderNo', 'Aufnr', 'RequestId', 'Ordno', 'Id'])
      || `sap-clinical-order-${index}`;
    const existingOrder = groupedOrders.get(id);
    const type = mapType(getField(record, ['OrderType', 'Type', 'ServiceType', 'Category']));
    const code = getField(record, ['Code', 'OrderCode', 'ServiceCode', 'ItemCode', 'CatalogCode']);
    const description = getField(record, [
      'Description', 'ItemDescription', 'OrderText', 'ServiceText', 'ShortText', 'Ktext', 'Text',
    ]);
    const item = {
      code,
      description: description || code,
      category: getField(record, ['Category', 'SubCategory', 'Department']),
      performingOu: getField(record, ['PerformingOu', 'OrderOu', 'ServiceOu', 'Department']),
    };

    if (existingOrder) {
      if (code || description) existingOrder.items.push(item);
      return;
    }

    const date = mapDate(getField(record, ['CreationDate', 'OrderDate', 'Erdat', 'Date']));
    const time = getField(record, ['CreationTime', 'OrderTime', 'Erzet', 'Time']);
    const order: ClinicalOrder = {
      id,
      type,
      items: code || description ? [item] : [],
      priority: mapPriority(getField(record, ['Priority', 'Prio', 'Urgency'])),
      status: mapStatus(getField(record, ['StatusText', 'Status', 'OrderStatus'])),
      timestamp: [date, time].filter(Boolean).join(' ') || '—',
    };
    if (type === 'Admission') {
      order.admissionDetails = {
        reason: getField(record, ['Reason', 'AdmissionReason', 'Description']),
        ward: getField(record, ['Ward', 'WardName']),
        notes: getField(record, ['Notes', 'ClinicalNotes']),
      };
    }
    groupedOrders.set(id, order);
  });

  return Array.from(groupedOrders.values());
};

export const clinicalOrderService = {
  async fetchForCase(caseNumber: string, patientId: string): Promise<ClinicalOrder[]> {
    if (!sapAuthService.getSession()) {
      throw new Error('Your SAP session has expired. Please sign in again.');
    }
    if (!caseNumber.trim() || !patientId.trim()) {
      throw new Error('A patient and case are required to load clinical orders.');
    }

    const filter = [
      `Falnr eq '${escapeODataValue(caseNumber.trim())}'`,
      `Patnr eq '${escapeODataValue(patientId.trim())}'`,
    ].join(' and ');
    const response = await sapAuthService.fetchOData(
      `clinicalOrderDetailsSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapAuthService.getSapClient()}`,
    );
    const responseBody = await response.text();
    if (!response.ok) {
      const message = getResponseMessage(responseBody);
      throw new Error(message || `Unable to load clinical orders from SAP (HTTP ${response.status}).`);
    }

    const payload = getResponsePayload(responseBody);
    if (payload === undefined) {
      throw new Error(getResponseMessage(responseBody) || 'SAP returned an invalid clinical orders response.');
    }

    if (payload && typeof payload === 'object' && 'error' in payload) {
      throw new Error(getSapErrorMessage(payload) || 'SAP returned an error while loading clinical orders.');
    }

    const records = getRecordList(payload);
    const errorRecord = records.find(
      (record) => getField(record, ['Status']).toUpperCase() === 'E' && getField(record, ['Message']),
    );
    if (errorRecord) {
      throw new Error(getField(errorRecord, ['Message']));
    }

    if (records.length === 0) {
      const message = getSapErrorMessage(payload);
      if (message) throw new Error(message);
    }

    return mapClinicalOrders(records);
  },
};

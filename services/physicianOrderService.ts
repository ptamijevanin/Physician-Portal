import { Order } from '../types';
import { sapAuthService } from './sapAuthService';

type SapRecord = Record<string, unknown>;

const inFlightRequests = new Map<string, Promise<Order[]>>();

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

const escapeODataValue = (value: string) => value.replace(/'/g, "''");

const mapStatus = (value: string): Order['status'] => {
  const normalized = value.toLowerCase();
  if (normalized.includes('execut')) return 'Executed';
  if (normalized.includes('cancel')) return 'Cancelled';
  if (normalized.includes('sign') || normalized.includes('complet')) return 'Signed';
  return 'Saved';
};

const mapOrder = (record: SapRecord, index: number): Order => {
  const id = getField(record, ['OrderId', 'PordId', 'Pordnr', 'Aufnr', 'Id']) || `sap-order-${index}`;
  const description =
    getField(record, ['OrderText', 'PordText', 'PordDesc', 'Description', 'Txt30', 'Ktext', 'Text']) ||
    id;
  const statusLabel = getField(record, ['StatusText', 'PordStatusText', 'Status', 'PordStatus']);
  const date = getField(record, ['OrderDate', 'Erdat', 'CreatedDate', 'Date']);
  const time = getField(record, ['OrderTime', 'Erzet', 'CreatedTime', 'Time']);
  const timestamp = [date, time].filter(Boolean).join(' ');

  return {
    id,
    type: getField(record, ['OrderType', 'PordType', 'Type']) || 'Physician',
    description,
    assignedTo: getField(record, ['AssignedTo', 'Responsible', 'EmployeeName', 'Ernam', 'Pernr']) || '—',
    status: mapStatus(statusLabel),
    timestamp: timestamp || getField(record, ['Timestamp', 'CreatedAt']) || '—',
    statusLabel: statusLabel || undefined,
  };
};

const loadOrders = async (
  institutionId: string,
  patientId: string,
  caseId: string,
  sapClient: string,
): Promise<Order[]> => {
  const filter = [
    `InstitutionId eq '${escapeODataValue(institutionId)}'`,
    `PatientId eq '${escapeODataValue(patientId)}'`,
    `CaseId eq '${escapeODataValue(caseId)}'`,
  ].join(' and ');
  const response = await sapAuthService.fetchOData(
    `GetPORDSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapClient}`,
  );
  if (!response.ok) {
    throw new Error(`Unable to load physician orders from SAP (HTTP ${response.status}).`);
  }

  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'error' in payload) {
    throw new Error('SAP returned an error while loading physician orders.');
  }

  return getRecordList(payload).map(mapOrder);
};

export const physicianOrderService = {
  fetchForCase(institutionId: string, patientId: string, caseId: string): Promise<Order[]> {
    if (!sapAuthService.getSession()) {
      throw new Error('Your SAP session has expired. Please sign in again.');
    }
    if (!institutionId.trim() || !patientId.trim() || !caseId.trim()) {
      throw new Error('An institution, patient, and case are required to load physician orders.');
    }

    const institution = institutionId.trim();
    const patient = patientId.trim();
    const selectedCase = caseId.trim();
    const sapClient = sapAuthService.getSapClient();
    const requestKey = JSON.stringify([sapClient, institution, patient, selectedCase]);
    const existingRequest = inFlightRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const request = loadOrders(institution, patient, selectedCase, sapClient)
      .finally(() => inFlightRequests.delete(requestKey));
    inFlightRequests.set(requestKey, request);
    return request;
  },
};

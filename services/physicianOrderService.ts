import { Order } from '../types';
import { sapAuthService } from './sapAuthService';
import { isOccupationalGroupCode, OCCUPATIONAL_GROUPS } from '../constants/occupationalGroups';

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
  const normalized = value.trim().toLowerCase();
  if (normalized === 'e0001') return 'Saved';
  if (normalized === 'e0002') return 'Signed';
  if (normalized.includes('execut')) return 'Executed';
  if (normalized.includes('cancel')) return 'Cancelled';
  if (normalized.includes('sign') || normalized.includes('complet')) return 'Signed';
  return 'Saved';
};

const formatDate = (value: string): string => {
  const compactDate = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactDate) return `${compactDate[1]}-${compactDate[2]}-${compactDate[3]}`;

  const formattedDate = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (formattedDate) return `${formattedDate[1]}-${formattedDate[2]}-${formattedDate[3]}`;

  const odataDate = value.match(/^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/);
  if (odataDate) {
    const date = new Date(Number(odataDate[1]));
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  }

  return value;
};

const formatTime = (value: string): string => {
  const explicitPeriod = value.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(AM|PM)$/i);
  if (explicitPeriod) {
    const hour = Number(explicitPeriod[1]);
    const minute = Number(explicitPeriod[2]);
    if (hour < 1 || hour > 12 || minute > 59) return value;
    return `${String(hour).padStart(2, '0')}:${explicitPeriod[2]} ${explicitPeriod[3].toUpperCase()}`;
  }

  const durationTime = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  const colonTime = value.match(/(?:^|T)(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?/);
  const compactTime = value.match(/^(\d{2})(\d{2})(?:\d{2})?$/);
  const hours = durationTime
    ? Number(durationTime[1] || '0')
    : Number(colonTime?.[1] || compactTime?.[1]);
  const minutes = durationTime
    ? durationTime[2] || '0'
    : colonTime?.[2] || compactTime?.[2];

  if (!minutes || hours < 0 || hours > 23 || Number(minutes) > 59) return value;

  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHour = String(hours % 12 || 12).padStart(2, '0');
  return `${displayHour}:${minutes.padStart(2, '0')} ${period}`;
};

const mapProfessionalGroup = (value: string): string => {
  const trimmedValue = value.trim();
  const code = trimmedValue.match(/^([A-Z]{4})(?:\s*[—-].*)?$/i)?.[1].toUpperCase();
  if (code && isOccupationalGroupCode(code)) return OCCUPATIONAL_GROUPS[code].label;
  return trimmedValue;
};

const mapOrder = (record: SapRecord, index: number): Order => {
  const id = getField(record, ['OrderId', 'PordId', 'Pordnr', 'Aufnr', 'Id']) || `sap-order-${index}`;
  const description =
    getField(record, ['ZphysOrder', 'OrderText', 'PordText', 'PordDesc', 'Description', 'Txt30', 'Ktext', 'Text']) ||
    id;
  const statusLabel = getField(record, ['StatusText', 'PordStatusText', 'Status', 'PordStatus']);
  const normalizedStatusLabel = statusLabel.toUpperCase();
  const displayStatusLabel =
    normalizedStatusLabel === 'E0001' ? 'Saved'
      : normalizedStatusLabel === 'E0002' ? 'Signed'
        : statusLabel;
  const date = formatDate(getField(record, ['CreationDate', 'OrderDate', 'Erdat', 'CreatedDate', 'Date']));
  const time = formatTime(getField(record, ['CreationTime', 'OrderTime', 'Erzet', 'CreatedTime', 'Time']));
  const professionalGroup = getField(record, ['ProfessionalGroup']);
  const timestamp = [date, time].filter(Boolean).join(' ');
  const employeeRespName = getField(record, ['EmployeeRespName']);
  const professionalGroupLabel = professionalGroup ? mapProfessionalGroup(professionalGroup) : '';
  const assignedTo = employeeRespName
    || mapProfessionalGroup(
      professionalGroup || getField(record, ['AssignedTo', 'Responsible', 'EmployeeName', 'Ernam', 'Pernr']),
    )
    || '—';

  return {
    id,
    type: getField(record, ['OrderType', 'PordType', 'Type']) || 'Physician',
    description,
    assignedTo,
    employeeRespName: employeeRespName || undefined,
    professionalGroupLabel: professionalGroupLabel || undefined,
    status: mapStatus(statusLabel),
    timestamp: timestamp || getField(record, ['Timestamp', 'CreatedAt']) || '—',
    statusLabel: displayStatusLabel || undefined,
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

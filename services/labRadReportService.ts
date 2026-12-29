import type { LabRadReport } from '../utils/generateLabRadReportPdf';
import { sapAuthService } from './sapAuthService';

type SapRecord = Record<string, unknown>;

const inFlightRequests = new Map<string, Promise<LabRadReport[]>>();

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

const getNestedRecords = (record: SapRecord, property: string): SapRecord[] => {
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === property.toLowerCase());
  const expanded = key ? record[key] : undefined;
  if (Array.isArray(expanded)) {
    return expanded.filter((item): item is SapRecord => !!item && typeof item === 'object');
  }
  if (!expanded || typeof expanded !== 'object') return [];

  const expandedRecord = expanded as SapRecord;
  const resultsKey = Object.keys(expandedRecord).find((candidate) => candidate.toLowerCase() === 'results');
  return resultsKey
    ? getRecordList({ value: expandedRecord[resultsKey] })
    : getRecordList(expanded);
};

const escapeODataValue = (value: string): string => value.replace(/'/g, "''");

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
  const duration = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  const colonTime = value.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  const compactTime = value.match(/^(\d{2})(\d{2})(?:\d{2})?$/);

  let hours: number;
  let minutes: number;
  if (explicitPeriod) {
    hours = Number(explicitPeriod[1]);
    minutes = Number(explicitPeriod[2]);
    if (hours < 1 || hours > 12 || minutes > 59) return value;
    if (explicitPeriod[3].toUpperCase() === 'PM' && hours < 12) hours += 12;
    if (explicitPeriod[3].toUpperCase() === 'AM' && hours === 12) hours = 0;
  } else if (duration) {
    hours = Number(duration[1] || '0');
    minutes = Number(duration[2] || '0');
  } else if (colonTime || compactTime) {
    hours = Number((colonTime || compactTime)?.[1]);
    minutes = Number((colonTime || compactTime)?.[2]);
  } else {
    return value;
  }

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return value;
  const period = hours >= 12 ? 'PM' : 'AM';
  return `${String(hours % 12 || 12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${period}`;
};

const mapReport = (record: SapRecord, index: number): LabRadReport | null => {
  const documentType = getField(record, ['Dokar']).toUpperCase();
  if (documentType !== 'LAB' && documentType !== 'RIS') return null;

  const type = documentType === 'LAB' ? 'Laboratory' : 'Radiology';
  const service = getField(record, ['RepText', 'Rep_Text']);
  const date = [formatDate(getField(record, ['Sdate'])), formatTime(getField(record, ['Stime']))]
    .filter(Boolean)
    .join(' ');
  const expandedResults = getNestedRecords(record, 'LabRadReptoResult');
  const details = expandedResults.map((result) => ({
    code: getField(result, ['Code', 'ServiceCode']),
    parameter: getField(result, ['ServDesc', 'Description', 'ServiceDescription', 'ServiceText']),
    result: getField(result, ['Value']),
    unit: getField(result, ['Unit']),
    referenceRange: getField(result, ['Reference']),
  }));
  const radiologyDetails = expandedResults
    .map((result) => getField(result, ['Results']))
    .filter(Boolean)
    .join('\n');

  return {
    id: getField(record, ['ReportId', 'Repnr', 'Repid', 'Id']) || `lab-rad-report-${index + 1}`,
    type,
    service,
    date,
    status: 'Final',
    performingOu: getField(record, ['Orgna']),
    physician: getField(record, ['Resppersname']),
    summary: type === 'Radiology' ? radiologyDetails : '',
    details: type === 'Laboratory' ? details : undefined,
  };
};

export const labRadReportService = {
  async fetchForCase(
    institutionId: string,
    patientId: string,
    caseNumber: string,
  ): Promise<LabRadReport[]> {
    const session = sapAuthService.getSession();
    if (!session) {
      throw new Error('Your SAP session has expired. Please sign in again.');
    }
    if (!institutionId.trim() || !patientId.trim() || !caseNumber.trim()) {
      throw new Error('An institution, patient, and case are required to load Lab/Rad reports.');
    }

    const normalizedInstitutionId = institutionId.trim();
    const normalizedPatientId = patientId.trim();
    const normalizedCaseNumber = caseNumber.trim();
    const sapClient = sapAuthService.getSapClient();
    const requestKey = JSON.stringify([
      session.authenticatedAt,
      sapClient,
      normalizedInstitutionId,
      normalizedPatientId,
      normalizedCaseNumber,
    ]);
    const existingRequest = inFlightRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const filter = [
      `Einri eq '${escapeODataValue(normalizedInstitutionId)}'`,
      `Patnr eq '${escapeODataValue(normalizedPatientId)}'`,
      `Falnr eq '${escapeODataValue(normalizedCaseNumber)}'`,
    ].join(' and ');
    const request = (async () => {
      const response = await sapAuthService.fetchOData(
        `LabRadReportSet?$filter=${encodeURIComponent(filter)}&$expand=LabRadReptoResult&$format=json&sap-client=${sapClient}`,
      );
      if (!response.ok) {
        throw new Error(`Unable to load Lab/Rad reports from SAP (HTTP ${response.status}).`);
      }

      const payload: unknown = await response.json();
      if (payload && typeof payload === 'object' && 'error' in payload) {
        throw new Error('SAP returned an error while loading Lab/Rad reports.');
      }

      return getRecordList(payload)
        .map(mapReport)
        .filter((report): report is LabRadReport => report !== null);
    })();
    inFlightRequests.set(requestKey, request);

    const clearRequest = () => {
      if (inFlightRequests.get(requestKey) === request) inFlightRequests.delete(requestKey);
    };
    void request.then(clearRequest, clearRequest);

    return request;
  },
};

import { sapAuthService } from './sapAuthService';

type SapRecord = Record<string, unknown>;

export interface DiagnosisSearchResult {
  code: string;
  description: string;
  context?: string;
}

const inFlightRequests = new Map<string, Promise<DiagnosisSearchResult[]>>();
const resultCache = new Map<string, DiagnosisSearchResult[]>();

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

const mapDiagnosis = (record: SapRecord, index: number): DiagnosisSearchResult => {
  const code = getField(record, [
    'DiagCode',
    'DiagnosisCode',
    'ICDCode',
    'IcdCode',
    'Icdd',
    'DiagId',
    'Diag',
    'Code',
    'Dkey',
  ]);
  const description = getField(record, [
    'DiagDesc',
    'DiagnosisDescription',
    'DiagText',
    'DiagnosisText',
    'Description',
    'Dtbez',
    'Bezei',
    'Text',
  ]);
  const context = getField(record, ['Context', 'LongText', 'Dtext']);

  return {
    code: code || `DIAG-${index + 1}`,
    description: description || code || `Diagnosis ${index + 1}`,
    ...(context ? { context } : {}),
  };
};

const loadDiagnoses = async (sapClient: string): Promise<DiagnosisSearchResult[]> => {
  const response = await sapAuthService.fetchOData(
    `SearchDiagSet?$format=json&sap-client=${sapClient}`,
  );
  if (!response.ok) {
    throw new Error(`Unable to load diagnosis search data from SAP (HTTP ${response.status}).`);
  }

  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'error' in payload) {
    throw new Error('SAP returned an error while loading diagnosis search data.');
  }

  return getRecordList(payload).map(mapDiagnosis);
};

export const diagnosisSearchService = {
  fetchAll(): Promise<DiagnosisSearchResult[]> {
    if (!sapAuthService.getSession()) {
      throw new Error('Your SAP session has expired. Please sign in again.');
    }

    const sapClient = sapAuthService.getSapClient();
    const cachedResults = resultCache.get(sapClient);
    if (cachedResults) return Promise.resolve(cachedResults);

    const existingRequest = inFlightRequests.get(sapClient);
    if (existingRequest) return existingRequest;

    const request = loadDiagnoses(sapClient)
      .then((diagnoses) => {
        resultCache.set(sapClient, diagnoses);
        return diagnoses;
      })
      .finally(() => inFlightRequests.delete(sapClient));
    inFlightRequests.set(sapClient, request);
    return request;
  },
};

import { sapAuthService } from './sapAuthService';

export interface PatientDetails {
  allergies: string[];
  riskFactors: string[];
}

type SapRecord = Record<string, unknown>;
const institutionRequests = new Map<string, Promise<SapRecord[]>>();

const getRecordList = (payload: unknown): SapRecord[] => {
  if (!payload || typeof payload !== 'object') return [];

  const data = payload as {
    d?: { results?: unknown } | unknown[];
    value?: unknown;
  };
  const results = Array.isArray(data.d) ? data.d : data.d?.results;
  const records = results || data.value;
  return Array.isArray(records)
    ? records.filter((record): record is SapRecord => !!record && typeof record === 'object')
    : [];
};

const getField = (record: SapRecord, field: string): string => {
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === field.toLowerCase());
  const value = key ? record[key] : undefined;
  return value === null || value === undefined ? '' : String(value).trim();
};

const getPatientName = (record: SapRecord): string => (
  getField(record, 'PatName') || getField(record, 'Patnr')
);

const getExpandedRecords = (record: SapRecord, relation: string): SapRecord[] => {
  const relationKey = Object.keys(record).find((candidate) => candidate.toLowerCase() === relation.toLowerCase());
  const expanded = relationKey ? record[relationKey] : undefined;
  if (!expanded || typeof expanded !== 'object') return [];

  if (Array.isArray(expanded)) {
    return expanded.filter((item): item is SapRecord => !!item && typeof item === 'object');
  }

  const expandedRecord = expanded as SapRecord;
  const resultsKey = Object.keys(expandedRecord).find((candidate) => candidate.toLowerCase() === 'results');
  const results = resultsKey ? expandedRecord[resultsKey] : undefined;
  if (Array.isArray(results)) {
    return results.filter((item): item is SapRecord => !!item && typeof item === 'object');
  }

  return [expandedRecord];
};

const getDescription = (record: SapRecord, fields: string[]): string => {
  for (const field of fields) {
    const value = getField(record, field);
    if (value) return value;
  }

  const descriptionKey = Object.keys(record).find(
    (key) => /desc|text|name/i.test(key) && typeof record[key] !== 'object',
  );
  return descriptionKey ? getField(record, descriptionKey) : '';
};

const getDescriptions = (record: SapRecord, relation: string, fields: string[]): string[] => (
  Array.from(new Set(
    getExpandedRecords(record, relation)
      .map((item) => getDescription(item, fields))
      .filter(Boolean),
  ))
);

const escapeODataValue = (value: string): string => value.replace(/'/g, "''");

export const patientDetailsService = {
  async fetchForInstitution(institutionId: string): Promise<SapRecord[]> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    const sapClient = sapAuthService.getSapClient();
    const normalizedInstitutionId = institutionId.trim();
    if (!normalizedInstitutionId) {
      throw new Error('An institution is required to load patient details.');
    }

    const requestKey = JSON.stringify([session.authenticatedAt, sapClient, normalizedInstitutionId]);
    const existingRequest = institutionRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const filter = `Einri eq '${escapeODataValue(normalizedInstitutionId)}'`;
    const request = (async () => {
      const response = await sapAuthService.fetchOData(
        `PatDetailsSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapClient}`,
      );

      if (!response.ok) {
        throw new Error(`Unable to load patients from SAP (HTTP ${response.status}).`);
      }

      const payload: unknown = await response.json();
      if (payload && typeof payload === 'object' && 'error' in payload) {
        throw new Error('SAP returned an error while loading patients.');
      }

      return getRecordList(payload).sort((a, b) =>
        getPatientName(a).localeCompare(getPatientName(b), undefined, { sensitivity: 'base' }) ||
        getField(a, 'Patnr').localeCompare(getField(b, 'Patnr'), undefined, { numeric: true, sensitivity: 'base' }),
      );
    })();
    institutionRequests.set(requestKey, request);

    const clearRequest = () => {
      if (institutionRequests.get(requestKey) === request) institutionRequests.delete(requestKey);
    };
    void request.then(clearRequest, clearRequest);

    return request;
  },

  async fetchForPatient(institutionId: string, patientId: string): Promise<PatientDetails> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    const sapClient = sapAuthService.getSapClient();
    if (!institutionId.trim() || !patientId.trim()) {
      throw new Error('An institution and patient are required to load patient details.');
    }

    const filter = [
      `Einri eq '${escapeODataValue(institutionId.trim())}'`,
      `Patnr eq '${escapeODataValue(patientId.trim())}'`,
    ].join(' and ');
    const response = await sapAuthService.fetchOData(
      `PatDetailsSet?$filter=${encodeURIComponent(filter)}&$expand=patToAllergy,patToRiskFactor&$format=json&sap-client=${sapClient}`,
    );

    if (!response.ok) {
      throw new Error(`Unable to load patient details from SAP (HTTP ${response.status}).`);
    }

    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && 'error' in payload) {
      throw new Error('SAP returned an error while loading patient details.');
    }

    const patientDetails = getRecordList(payload)[0];
    if (!patientDetails) return { allergies: [], riskFactors: [] };

    return {
      allergies: getDescriptions(patientDetails, 'patToAllergy', [
        'AllergyDesc',
        'AllergyText',
        'AllergyName',
        'Allergy',
        'Description',
      ]),
      riskFactors: getDescriptions(patientDetails, 'patToRiskFactor', [
        'RiskFactorDesc',
        'RiskFactorText',
        'RiskFactorName',
        'RiskFactor',
        'Description',
      ]),
    };
  },
};

import { sapAuthService } from './sapAuthService';
import { DiagnosisType } from '../types';

type SapRecord = Record<string, unknown>;

export interface PatientCaseDetail {
  caseNumber: string;
  caseType?: 'Inpatient' | 'Outpatient';
  department?: string;
  admissionDate?: string;
  visitDateTime?: string;
  status?: 'Active' | 'Closed';
  physician?: string;
  wardBed?: string;
}

const inFlightRequests = new Map<string, Promise<PatientCaseDetail[]>>();
const inFlightDiagnosisRequests = new Map<string, Promise<CaseDiagnosis[]>>();

export interface CaseDiagnosis {
  description: string;
  type: DiagnosisType;
}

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

const getField = (record: SapRecord, field: string): string => {
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === field.toLowerCase());
  const value = key ? record[key] : undefined;
  return value === null || value === undefined ? '' : String(value).trim();
};

const getOptionalField = (record: SapRecord, fields: string[]): string | undefined => {
  for (const field of fields) {
    const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === field.toLowerCase());
    if (key) return getField(record, key);
  }
  return undefined;
};

const isSapFlagEnabled = (record: SapRecord, field: string): boolean => {
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === field.toLowerCase());
  const value = key ? record[key] : undefined;
  if (value === true || value === 1) return true;
  return typeof value === 'string' && ['X', 'TRUE', '1', 'YES'].includes(value.trim().toUpperCase());
};

const getDiagnosisType = (record: SapRecord): DiagnosisType => {
  const flags: Array<[string, DiagnosisType]> = [
    ['Ewdia', 'Referral Diagnosis'],
    ['Bhdia', 'Treatment Diagnosis'],
    ['Afdia', 'Admitting'],
    ['Endia', 'Discharge'],
    ['Fhdia', 'Dept. Main Diagnosis'],
    ['Khdia', 'Primary Diagnosis'],
    ['Opdia', 'Post-Operative'],
    ['Ardia', 'Working Diagnosis'],
    ['Podia', 'Pre-Operative'],
    ['Tudia', 'Cause of Death'],
    ['Diabz', 'Chronic'],
  ];

  return flags.find(([field]) => isSapFlagEnabled(record, field))?.[1] || 'Unknown';
};

const formatSapDate = (value: string): string => {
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

const parseCaseType = (value: string | undefined): PatientCaseDetail['caseType'] => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'i' || normalized.includes('inpatient')) return 'Inpatient';
  if (normalized === 'o' || normalized.includes('outpatient')) return 'Outpatient';
  return undefined;
};

const parseStatus = (value: string | undefined): PatientCaseDetail['status'] => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (['active', 'actual', 'open', 'a', 'in progress'].includes(normalized)) return 'Active';
  if (['closed', 'complete', 'completed', 'treatment completed', 'c'].includes(normalized)) return 'Closed';
  return undefined;
};

const mapCaseDetail = (record: SapRecord): PatientCaseDetail | null => {
  const caseNumber = getOptionalField(record, ['Falnr', 'CaseNumber', 'CaseNo']);
  if (!caseNumber) return null;

  const locationFields = [
    getOptionalField(record, ['Ward']),
    getOptionalField(record, ['Bed']),
    getOptionalField(record, ['Room']),
  ];
  const hasLocationFields = locationFields.some((value) => value !== undefined);
  const wardBed = getOptionalField(record, ['WardBed'])
    ?? (hasLocationFields
      ? locationFields.filter((value): value is string => !!value).join(' / ')
      : undefined);
  const admissionDate = getOptionalField(record, [
    'CaseDate',
    'AdmissionDate',
    'Admissiondate',
    'Begdt',
    'Begda',
    'Bwidt',
    'VisitDate',
  ]);

  return {
    caseNumber,
    caseType: parseCaseType(getOptionalField(record, ['CaseType', 'CaseTypeDesc', 'PatientType'])),
    department: getOptionalField(record, ['Dept', 'TreatOu', 'DeptOu', 'Department']),
    admissionDate: admissionDate === undefined ? undefined : formatSapDate(admissionDate),
    visitDateTime: getOptionalField(record, ['VisitDateTime', 'DateTime']),
    status: parseStatus(getOptionalField(record, ['Status', 'CaseStatus'])),
    physician: getOptionalField(record, ['AttendingPhysician', 'PhysicianName', 'Physician']),
    wardBed,
  };
};

const loadPatientCases = async (
  institutionId: string,
  patientId: string,
  sapClient: string,
): Promise<PatientCaseDetail[]> => {
  const escapeODataValue = (value: string) => value.replace(/'/g, "''");
  const filter = [
    `Einri eq '${escapeODataValue(institutionId)}'`,
    `Patnr eq '${escapeODataValue(patientId)}'`,
  ].join(' and ');
  const response = await sapAuthService.fetchOData(
    `caseDetailsSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapClient}`,
  );

  if (!response.ok) {
    throw new Error(`Unable to load patient case history from SAP (HTTP ${response.status}).`);
  }

  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'error' in payload) {
    throw new Error('SAP returned an error while loading patient case history.');
  }

  return getRecordList(payload)
    .map(mapCaseDetail)
    .filter((record): record is PatientCaseDetail => record !== null);
};

const loadCaseDiagnoses = async (
  institutionId: string,
  patientId: string,
  caseNumber: string,
  sapClient: string,
): Promise<CaseDiagnosis[]> => {
  const escapeODataValue = (value: string) => value.replace(/'/g, "''");
  const filter = [
    `Einri='${escapeODataValue(institutionId)}'`,
    `Patnr='${escapeODataValue(patientId)}'`,
    `Falnr='${escapeODataValue(caseNumber)}'`,
  ].join(',');
  const response = await sapAuthService.fetchOData(
    `caseDetailsSet(${filter})/caseToDiagnosis?$format=json&sap-client=${sapClient}`,
  );

  if (!response.ok) {
    throw new Error(`Unable to load case diagnoses from SAP (HTTP ${response.status}).`);
  }

  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'error' in payload) {
    throw new Error('SAP returned an error while loading case diagnoses.');
  }

  const diagnoses = getRecordList(payload)
    .map((diagnosis) => ({
      description: getField(diagnosis, 'DiagDesc'),
      type: getDiagnosisType(diagnosis),
    }))
    .filter((diagnosis) => diagnosis.description);

  return Array.from(
    new Map(diagnoses.map((diagnosis) => [
      JSON.stringify([diagnosis.description, diagnosis.type]),
      diagnosis,
    ])).values(),
  );
};

export const caseDetailService = {
  fetchForPatient(institutionId: string, patientId: string): Promise<PatientCaseDetail[]> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || !patientId.trim()) {
      throw new Error('An institution and patient are required to load case history.');
    }

    const institution = institutionId.trim();
    const patient = patientId.trim();
    const sapClient = sapAuthService.getSapClient();
    const requestKey = JSON.stringify([sapClient, institution, patient]);
    const existingRequest = inFlightRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const request = loadPatientCases(institution, patient, sapClient)
      .finally(() => inFlightRequests.delete(requestKey));
    inFlightRequests.set(requestKey, request);
    return request;
  },

  fetchDiagnoses(institutionId: string, patientId: string, caseNumber: string): Promise<CaseDiagnosis[]> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || !patientId.trim() || !caseNumber.trim()) {
      throw new Error('An institution, patient, and case are required to load diagnoses.');
    }

    const institution = institutionId.trim();
    const patient = patientId.trim();
    const caseId = caseNumber.trim();
    const sapClient = sapAuthService.getSapClient();
    const requestKey = JSON.stringify([sapClient, institution, patient, caseId]);
    const existingRequest = inFlightDiagnosisRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const request = loadCaseDiagnoses(institution, patient, caseId, sapClient)
      .finally(() => inFlightDiagnosisRequests.delete(requestKey));
    inFlightDiagnosisRequests.set(requestKey, request);
    return request;
  },
};

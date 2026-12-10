import { ClinicalDocument } from '../types';
import { sapAuthService } from './sapAuthService';
import { SOAPDocumentData } from '../components/SOAPDocumentForm';

type SapRecord = Record<string, unknown>;

export interface SapDocumentKeys {
  documentType: string;
  documentNumber: string;
  documentVersion: string;
  documentPart: string;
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

const getField = (record: SapRecord, fields: string[]): string => {
  const key = Object.keys(record).find((candidate) =>
    fields.some((field) => candidate.toLowerCase() === field.toLowerCase()),
  );
  const value = key ? record[key] : undefined;
  return value === null || value === undefined ? '' : String(value).trim();
};

const getSapErrorMessage = (payload: unknown): string | undefined => {
  if (!payload || typeof payload !== 'object') return undefined;
  const error = 'error' in payload ? payload.error : payload;
  if (!error || typeof error !== 'object') return undefined;

  const message = 'message' in error ? error.message : undefined;
  if (typeof message === 'string' && message.trim()) return message.trim();
  if (message && typeof message === 'object' && 'value' in message &&
    typeof message.value === 'string' && message.value.trim()) {
    return message.value.trim();
  }

  const innerError = 'innererror' in error ? error.innererror : undefined;
  if (innerError && typeof innerError === 'object' && 'errordetails' in innerError &&
    Array.isArray(innerError.errordetails)) {
    const detail = innerError.errordetails.find(
      (item): item is { message: string } =>
        !!item && typeof item === 'object' && 'message' in item &&
        typeof item.message === 'string' && !!item.message.trim(),
    );
    if (detail) return detail.message.trim();
  }

  return undefined;
};

const readSapErrorMessage = async (response: Response): Promise<string | undefined> => {
  const body = await response.text();
  const trimmedBody = body.trim();
  if (!trimmedBody) return undefined;

  const contentType = response.headers.get('content-type')?.toLowerCase() || '';
  if (contentType.includes('json') || trimmedBody.startsWith('{')) {
    try {
      const message = getSapErrorMessage(JSON.parse(trimmedBody) as unknown);
      if (message) return message;
    } catch {
      // Fall through to XML or plain-text handling.
    }
  }

  if (contentType.includes('xml') || trimmedBody.startsWith('<')) {
    const parsed = new DOMParser().parseFromString(trimmedBody, 'application/xml');
    const message = Array.from(parsed.getElementsByTagName('*'))
      .find((element) => element.localName.toLowerCase() === 'message')
      ?.textContent?.trim();
    if (message) return message;
  }

  return trimmedBody;
};

const escapeODataValue = (value: string) => value.replace(/'/g, "''");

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
    if (hour < 1 || hour > 12 || Number(explicitPeriod[2]) > 59) return value;
    return `${String(Number(explicitPeriod[1]) || 12).padStart(2, '0')}:${explicitPeriod[2]} ${explicitPeriod[3].toUpperCase()}`;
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

const mapDocument = (record: SapRecord, index: number): ClinicalDocument => {
  const keys: SapDocumentKeys = {
    documentType: getField(record, ['Dokar']),
    documentNumber: getField(record, ['Doknr']),
    documentVersion: getField(record, ['Dokvr']),
    documentPart: getField(record, ['Doktl']),
  };
  const description =
    getField(record, ['Dtbez', 'Description', 'DocDesc', 'Doktx', 'Dokument']) ||
    keys.documentNumber ||
    `Document ${index + 1}`;
  const statusLabel = getField(record, ['Dostx']);
  const rawStatus = (statusLabel || getField(record, ['Status', 'DocStatus'])).toLowerCase();
  const status: ClinicalDocument['status'] =
    rawStatus.includes('draft') ? 'Draft'
      : rawStatus.includes('review') ? 'Reviewed'
        : rawStatus.includes('pending') ? 'Pending'
          : 'Signed';

  return {
    id: `${keys.documentType}-${keys.documentNumber}-${keys.documentVersion}-${keys.documentPart}`,
    date: formatDate(getField(record, ['Dokdt', 'DocDate', 'Erdat', 'Date'])),
    time: formatTime(getField(record, ['Doktm', 'DocTime', 'Erzet', 'Time', 'Dotim'])),
    department: getField(record, ['Department', 'Dept', 'TreatOu']),
    status,
    statusLabel: statusLabel || undefined,
    description,
    responsible: getField(record, ['Responsible', 'CreatedBy', 'Ernam', 'Employee']),
    hasPDF: true,
    xmlContent: '',
    sapDocumentKeys: keys,
  };
};

const mapSoapDocumentData = (record: SapRecord): SOAPDocumentData => {
  const diagnosisField = Object.keys(record).find(
    (field) => field.toLowerCase() === 'soaptosoapdiagnosis',
  );
  const diagnosisRecords = getRecordList({
    d: diagnosisField ? record[diagnosisField] : undefined,
  });
  const complaints = getField(record, ['Complaints'])
    .split(/\r?\n/)
    .map((complaint) => complaint.trim())
    .filter(Boolean);

  return {
    purposeOfVisit: getField(record, ['Purposeofvisit', 'PurposeOfVisit']),
    complaints,
    subjective: getField(record, ['Subjective']),
    objective: getField(record, ['Objective']),
    assessment: getField(record, ['Assessment']),
    plan: getField(record, ['Plan']),
    icdDiagnoses: diagnosisRecords.map((diagnosis) => {
      const code = getField(diagnosis, ['Dkey1', 'DiagnosisCode', 'ICDCode', 'Code']);
      return {
        code,
        description:
          getField(diagnosis, ['Dtext', 'DiagnosisDescription', 'Description', 'Text']) || code,
      };
    }).filter((diagnosis) => diagnosis.code),
  };
};

const readPdfBlob = async (response: Response): Promise<Blob> => {
  const contentType = response.headers.get('content-type')?.toLowerCase() || '';
  if (contentType.includes('application/pdf')) return response.blob();
  if (!contentType.includes('json')) {
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
    if (new TextDecoder().decode(signature) === '%PDF-') {
      return new Blob([blob], { type: 'application/pdf' });
    }
    throw new Error('SAP returned a response that is not a PDF document.');
  }

  const payload: unknown = await response.json();
  const record = getRecordList(payload)[0];
  if (!record) throw new Error('SAP returned no PDF document data.');

  const encoded = getField(record, ['Pdf', 'PdfData', 'DocPdf', 'FileContent', 'Content', 'Xstring']);
  if (!encoded) throw new Error('SAP returned a document without PDF content.');
  const base64 = encoded.replace(/^data:application\/pdf;base64,/i, '').replace(/\s/g, '');

  try {
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new Blob([bytes], { type: 'application/pdf' });
  } catch {
    throw new Error('SAP returned invalid PDF content.');
  }
};

export const sapDocumentService = {
  async fetchSoapDocument(
    institutionId: string,
    keys: SapDocumentKeys,
  ): Promise<SOAPDocumentData> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || Object.values(keys).some((value) => !value.trim())) {
      throw new Error('An institution and complete SAP document identifiers are required to load the SOAP document.');
    }

    const filter = [
      `Einri eq '${escapeODataValue(institutionId.trim())}'`,
      `Dokar eq '${escapeODataValue(keys.documentType)}'`,
      `Doknr eq '${escapeODataValue(keys.documentNumber)}'`,
      `Dokvr eq '${escapeODataValue(keys.documentVersion)}'`,
      `Doktl eq '${escapeODataValue(keys.documentPart)}'`,
    ].join(' and ');
    const response = await sapAuthService.fetchOData(
      `SOAPDataSet?$filter=${encodeURIComponent(filter)}&$expand=SOAPtoSOAPDiagnosis&$format=json&sap-client=${sapAuthService.getSapClient()}`,
    );
    if (!response.ok) {
      const sapMessage = await readSapErrorMessage(response);
      throw new Error(sapMessage || `Unable to load the SOAP document from SAP (HTTP ${response.status}).`);
    }

    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && 'error' in payload) {
      throw new Error(getSapErrorMessage(payload) || 'SAP returned an error while loading the SOAP document.');
    }

    const record = getRecordList(payload)[0];
    if (!record) throw new Error('SAP returned no SOAP document data.');
    return mapSoapDocumentData(record);
  },

  async signDocument(keys: SapDocumentKeys): Promise<void> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (Object.values(keys).some((value) => !value.trim())) {
      throw new Error('SAP document identifiers are incomplete; unable to sign the document.');
    }

    await sapAuthService.refreshCsrfToken();

    const functionParameters = new URLSearchParams({
      DOKAR: `'${escapeODataValue(keys.documentType)}'`,
      DOKNR: `'${escapeODataValue(keys.documentNumber)}'`,
      DOKVR: `'${escapeODataValue(keys.documentVersion)}'`,
      DOKTL: `'${escapeODataValue(keys.documentPart)}'`,
      'sap-client': sapAuthService.getSapClient(),
    });
    const response = await sapAuthService.fetchOData(
      `SignDocument?${functionParameters.toString()}`,
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
      },
    );
    if (!response.ok) {
      const sapMessage = await readSapErrorMessage(response);
      throw new Error(sapMessage || `Unable to sign the document in SAP (HTTP ${response.status}).`);
    }
  },

  async saveSoapDocument(
    institutionId: string,
    patientId: string,
    caseNumber: string,
    data: SOAPDocumentData,
    sourceDocumentKeys?: SapDocumentKeys,
  ): Promise<void> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || !patientId.trim() || !caseNumber.trim()) {
      throw new Error('An institution, patient, and case are required to save a SOAP document.');
    }

    await sapAuthService.refreshCsrfToken();

    const response = await sapAuthService.fetchOData(
      `SOAPDataSet?sap-client=${sapAuthService.getSapClient()}`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'Accept': 'application/json',},
        body: JSON.stringify({
          Einri: institutionId.trim(),
          Patnr: patientId.trim(),
          Falnr: caseNumber.trim(),
          ...(sourceDocumentKeys
            ? {
                Dokar: sourceDocumentKeys.documentType,
                Doknr: sourceDocumentKeys.documentNumber,
                Dokvr: sourceDocumentKeys.documentVersion,
                Doktl: sourceDocumentKeys.documentPart,
              }
            : {}),
          Purposeofvisit: data.purposeOfVisit,
          Complaints: data.complaints.join('\n'),
          Subjective: data.subjective,
          Objective: data.objective,
          Plan: data.plan,
          Assessment: data.assessment,
          SOAPtoSOAPDiagnosis: {
            results: data.icdDiagnoses.map((diagnosis, index) => ({
              Museq: String(index + 1).padStart(4, '0'),
              Dkey1: diagnosis.code,
            })),
          },
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Unable to save SOAP document to SAP (HTTP ${response.status}).`);
    }
  },

  async fetchDocuments(
    institutionId: string,
    patientId: string,
    caseNumber: string,
  ): Promise<ClinicalDocument[]> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || !patientId.trim() || !caseNumber.trim()) {
      throw new Error('An institution, patient, and case are required to load documents.');
    }

    const filter = [
      `Einri eq '${escapeODataValue(institutionId.trim())}'`,
      `Patnr eq '${escapeODataValue(patientId.trim())}'`,
      `Falnr eq '${escapeODataValue(caseNumber.trim())}'`,
    ].join(' and ');
    const response = await sapAuthService.fetchOData(
      `GetDocumentSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapAuthService.getSapClient()}`,
    );
    if (!response.ok) {
      throw new Error(`Unable to load documents from SAP (HTTP ${response.status}).`);
    }

    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && 'error' in payload) {
      throw new Error('SAP returned an error while loading documents.');
    }

    return getRecordList(payload).map(mapDocument);
  },

  async fetchPdf(keys: SapDocumentKeys): Promise<Blob> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (Object.values(keys).some((value) => !value.trim())) {
      throw new Error('SAP document identifiers are incomplete; unable to load its PDF.');
    }

    const filter = [
      `Dokar='${escapeODataValue(keys.documentType)}'`,
      `Doknr='${escapeODataValue(keys.documentNumber)}'`,
      `Dokvr='${escapeODataValue(keys.documentVersion)}'`,
      `Doktl='${escapeODataValue(keys.documentPart)}'`,
    ].join(',');
    const response = await sapAuthService.fetchOData(
      `DocPDFSet(${(filter)})/$value?sap-client=${sapAuthService.getSapClient()}`,
      { headers: { Accept: 'application/pdf, application/json' } },
    );
    if (!response.ok) {
      const sapMessage = await readSapErrorMessage(response);
      throw new Error(sapMessage || `Unable to load the document PDF from SAP (HTTP ${response.status}).`);
    }
    return readPdfBlob(response);
  },
};

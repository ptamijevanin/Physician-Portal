import { sapAuthService } from './sapAuthService';
import { ProgressNoteHistory } from '../types';

type SapRecord = Record<string, unknown>;

const inFlightRequests = new Map<string, Promise<ProgressNoteHistory[]>>();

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

const getNoteText = (record: SapRecord): string => {
  const noteFields = [
    'ProgNote',
    'ProgNoteText',
    'ProgressNote',
    'ProgressNoteText',
    'NoteText',
    'LongText',
    'Note',
    'Text',
    'Value',
  ];

  for (const field of noteFields) {
    const text = getField(record, field);
    if (text) return text;
  }

  const noteKey = Object.keys(record).find(
    (key) => /prog.*note|note.*text/i.test(key) && typeof record[key] === 'string',
  );
  return noteKey ? getField(record, noteKey) : '';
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

const formatSapTime = (value: string): string => {
  const durationTime = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  const timeParts = value.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/)
    || value.match(/^(\d{2})(\d{2})(\d{2})$/);
  const hour = durationTime
    ? Number(durationTime[1] || 0)
    : timeParts
      ? Number(timeParts[1])
      : Number.NaN;
  const minute = durationTime
    ? Number(durationTime[2] || 0)
    : timeParts
      ? Number(timeParts[2])
      : Number.NaN;

  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute > 59) {
    return value;
  }

  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;
  return `${String(displayHour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${period}`;
};

const loadProgressNotes = async (
  institutionId: string,
  patientId: string,
  sapClient: string,
): Promise<ProgressNoteHistory[]> => {
  const escapeODataValue = (value: string) => value.replace(/'/g, "''");
  const filter = [
    `Einri eq '${escapeODataValue(institutionId)}'`,
    `PatientId eq '${escapeODataValue(patientId)}'`,
  ].join(' and ');
  const response = await sapAuthService.fetchOData(
    `GetProgNoteSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapClient}`,
  );

  if (!response.ok) {
    throw new Error(`Unable to load progress notes from SAP (HTTP ${response.status}).`);
  }

  const payload: unknown = await response.json();
  if (payload && typeof payload === 'object' && 'error' in payload) {
    throw new Error('SAP returned an error while loading progress notes.');
  }

  return getRecordList(payload)
    .map((record) => ({
      user: getField(record, 'EmployeeRespName'),
      text: getNoteText(record),
      groupCode: getField(record, 'ProfGroup'),
      department: getField(record, 'DocumentOuName'),
      date: formatSapDate(getField(record, 'ActionDate')),
      time: formatSapTime(getField(record, 'ActionTime')),
    }))
    .filter((record) => record.text);
};

export const progressNoteService = {
  fetchForPatient(institutionId: string, patientId: string): Promise<ProgressNoteHistory[]> {
    const session = sapAuthService.getSession();
    if (!session) throw new Error('Your SAP session has expired. Please sign in again.');
    if (!institutionId.trim() || !patientId.trim()) {
      throw new Error('An institution and patient are required to load progress notes.');
    }

    const institution = institutionId.trim();
    const patient = patientId.trim();
    const sapClient = sapAuthService.getSapClient();
    const requestKey = JSON.stringify([sapClient, institution, patient]);
    const existingRequest = inFlightRequests.get(requestKey);
    if (existingRequest) return existingRequest;

    const request = loadProgressNotes(institution, patient, sapClient)
      .finally(() => inFlightRequests.delete(requestKey));
    inFlightRequests.set(requestKey, request);
    return request;
  },
};

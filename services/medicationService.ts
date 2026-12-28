import { Medication } from '../types';
import { sapAuthService } from './sapAuthService';

type SapRecord = Record<string, unknown>;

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

const formatTime = (value: string): string | undefined => {
  const explicitPeriod = value.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(AM|PM)$/i);
  const duration = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  const colonTime = value.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  const compactTime = value.match(/^(\d{2})(\d{2})(?:\d{2})?$/);

  let hours: number;
  let minutes: number;
  if (explicitPeriod) {
    hours = Number(explicitPeriod[1]);
    minutes = Number(explicitPeriod[2]);
    if (hours < 1 || hours > 12) return undefined;
    if (explicitPeriod[3].toUpperCase() === 'PM' && hours < 12) hours += 12;
    if (explicitPeriod[3].toUpperCase() === 'AM' && hours === 12) hours = 0;
  } else if (duration) {
    hours = Number(duration[1] || '0');
    minutes = Number(duration[2] || '0');
  } else if (colonTime || compactTime) {
    hours = Number((colonTime || compactTime)?.[1]);
    minutes = Number((colonTime || compactTime)?.[2]);
  } else {
    return undefined;
  }

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return undefined;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
};

const formatDisplayTime = (value: string): string => {
  const [rawHours, minutes] = value.split(':');
  const hours = Number(rawHours);
  const period = hours >= 12 ? 'PM' : 'AM';
  return `${String(hours % 12 || 12).padStart(2, '0')}:${minutes} ${period}`;
};

const mapStatus = (value: string): Medication['status'] => {
  const normalized = value.toLowerCase();
  if (normalized.includes('discontinu') || normalized.includes('cancel')) return 'Discontinued';
  if (normalized.includes('complet') || normalized.includes('finish')) return 'Completed';
  if (normalized.includes('active')) return 'Active';
  return 'Signed';
};

const mapMedication = (record: SapRecord, index: number): Medication => {
  const name = getField(record, [
    'OrdDescr',
    'MedicationName', 'MedName', 'MedicationText', 'MedText', 'DrugName', 'DrugText', 'Name', 'Description',
  ]);
  const status = getField(record, ['Statustxt', 'Status', 'MedicationStatus', 'StatusText']);
  const endDate = getField(record, ['Movdt', 'ValidityDate', 'EndDate', 'Endda', 'Enddt', 'ValidTo']);
  const endTime = formatTime(getField(record, ['Movtt']));
  const formattedEndDate = endDate ? formatDate(endDate) : '';
  const validityDate = formattedEndDate
    ? `${formattedEndDate}${endTime ? `T${endTime}` : ''}`
    : undefined;

  return {
    id: getField(record, ['MedicationId', 'MedId', 'Mednr', 'Id']) || `sap-medication-${index}`,
    name,
    genericName: getField(record, ['GenericName', 'Generic', 'ActiveIngredient']) || name,
    dosage: getField(record, ['DosageDescr', 'Dosage', 'Dose', 'DoseText', 'Strength']),
    frequency: getField(record, ['Frequency', 'Freq', 'DosingFrequency']),
    route: getField(record, ['Route', 'AdministrationRoute', 'RouteText']),
    startDate: formatDate(getField(record, ['StartDate', 'Begda', 'Begdt', 'ValidFrom'])),
    validityDate,
    validityDateDisplay: formattedEndDate
      ? `${formattedEndDate}${endTime ? ` ${formatDisplayTime(endTime)}` : ''}`
      : undefined,
    responsibleEmployee: getField(record, [
      'Resppersname', 'EmployeeRespName', 'ResponsibleEmployee', 'Prescriber',
    ]) || undefined,
    status: mapStatus(status),
    statusLabel: status || undefined,
  };
};

export const medicationService = {
  async fetchForCase(institutionId: string, patientId: string, caseNumber: string): Promise<Medication[]> {
    if (!sapAuthService.getSession()) {
      throw new Error('Your SAP session has expired. Please sign in again.');
    }
    if (!institutionId.trim() || !patientId.trim() || !caseNumber.trim()) {
      throw new Error('An institution, patient, and case are required to load medications.');
    }

    const filter = [
      `Einri eq '${escapeODataValue(institutionId.trim())}'`,
      `Patnr eq '${escapeODataValue(patientId.trim())}'`,
      `Falnr eq '${escapeODataValue(caseNumber.trim())}'`,
    ].join(' and ');
    const response = await sapAuthService.fetchOData(
      `GetMedicationSet?$filter=${encodeURIComponent(filter)}&$format=json&sap-client=${sapAuthService.getSapClient()}`,
    );
    if (!response.ok) {
      throw new Error(`Unable to load medications from SAP (HTTP ${response.status}).`);
    }

    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && 'error' in payload) {
      throw new Error('SAP returned an error while loading medications.');
    }

    return getRecordList(payload).map(mapMedication);
  },
};

import { OccupationalGroupCode } from '../types';

export const OCCUPATIONAL_GROUPS: Record<
  OccupationalGroupCode,
  { label: string; color: string; bg: string; border: string; accent: string }
> = {
  DOCT: { label: 'Physician', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200', accent: 'border-l-emerald-500' },
  NURS: { label: 'Nursing', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200', accent: 'border-l-emerald-500' },
  OTHE: { label: 'Other', color: 'text-slate-700', bg: 'bg-slate-50', border: 'border-slate-200', accent: 'border-l-slate-400' },
  PHYS: { label: 'Physiotherapy', color: 'text-orange-700', bg: 'bg-orange-50', border: 'border-orange-200', accent: 'border-l-orange-500' },
  PHAR: { label: 'Pharmacist', color: 'text-purple-700', bg: 'bg-purple-50', border: 'border-purple-200', accent: 'border-l-purple-500' },
  TRIA: { label: 'Triage Staff', color: 'text-red-700', bg: 'bg-red-50', border: 'border-red-200', accent: 'border-l-red-500' },
  TECH: { label: 'Technician', color: 'text-teal-700', bg: 'bg-teal-50', border: 'border-teal-200', accent: 'border-l-teal-500' },
  THER: { label: 'Therapist', color: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200', accent: 'border-l-emerald-500' },
  ITST: { label: 'IT Department Staff', color: 'text-zinc-700', bg: 'bg-zinc-50', border: 'border-zinc-200', accent: 'border-l-zinc-500' },
  DIET: { label: 'Dietician', color: 'text-lime-700', bg: 'bg-lime-50', border: 'border-lime-200', accent: 'border-l-lime-500' },
  PSYC: { label: 'Psychologist', color: 'text-fuchsia-700', bg: 'bg-fuchsia-50', border: 'border-fuchsia-200', accent: 'border-l-fuchsia-500' },
  SPTH: { label: 'Speech Therapist', color: 'text-teal-700', bg: 'bg-teal-50', border: 'border-teal-200', accent: 'border-l-teal-500' },
  RTTH: { label: 'Respiratory Therapist', color: 'text-teal-700', bg: 'bg-teal-50', border: 'border-teal-200', accent: 'border-l-teal-500' },
  SOWR: { label: 'Social Worker', color: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200', accent: 'border-l-amber-500' },
};

export const isOccupationalGroupCode = (value: string): value is OccupationalGroupCode =>
  Object.prototype.hasOwnProperty.call(OCCUPATIONAL_GROUPS, value);

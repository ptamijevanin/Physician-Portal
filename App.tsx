
import React, { useState, useMemo, useEffect } from 'react';
import { ViewType, Patient, PatientCaseSummary, Doctor, Encounter, InpatientCase } from './types';
import { MOCK_PATIENTS, MOCK_DOCTORS, MOCK_INPATIENT_LIST, MOCK_ENCOUNTERS } from './constants';
import { getDefaultCaseNumber, getPatientCases } from './utils/patientCaseHistory';
import Layout from './components/Layout';
import Dashboard from './components/Dashboard';
import DiagnosisView from './components/DiagnosisView';
import AgendaView from './components/AgendaView';
import Login from './components/Login';
import PatientData from './components/PatientData';
import ProfileView from './components/ProfileView';
import { sapAuthService, SapInstitution } from './services/sapAuthService';
import { institutionService } from './services/institutionService';
import { physicianProfileService } from './services/physicianProfileService';
import { InpatientVisit, inpatientVisitService } from './services/inpatientVisitService';
import { OutpatientVisit, outpatientVisitService } from './services/outpatientVisitService';
import { patientDetailsService } from './services/patientDetailsService';
import { caseDetailService } from './services/caseDetailService';
import InstitutionSelectorModal from './components/InstitutionSelectorModal';
import { Calendar, List, Info, ChevronRight, Activity, MapPin, Clock, Award, BookOpen, User, UserPlus, Search, Stethoscope, Mail, Phone, ExternalLink, HeartPulse, Settings, Bed, Filter, AlertCircle, CheckCircle, ArrowLeft } from 'lucide-react';

type ActivePatientRecord = Patient & {
  recordId: string;
  caseType: 'Inpatient' | 'Outpatient';
  diagnosis: string;
  location: string;
  visitDateTime?: string;
  status?: string;
  displayAge?: string;
};

const calculateAge = (dob: string) => {
  if (!dob) return '';
  const birthDate = new Date(dob);
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) age--;
  return age;
};

const normalizeGender = (gender: string): Patient['gender'] => {
  const normalizedGender = gender.trim().toLowerCase();
  if (['male', 'm', '1'].includes(normalizedGender)) return 'Male';
  if (['female', 'f', '2'].includes(normalizedGender)) return 'Female';
  return 'Other';
};

const getPatientDetailField = (record: Record<string, unknown>, fields: string[]): string => {
  const key = Object.keys(record).find((candidate) =>
    fields.some((field) => candidate.toLowerCase() === field.toLowerCase()),
  );
  const value = key ? record[key] : undefined;
  return value === null || value === undefined ? '' : String(value).trim();
};

const formatPatientDate = (value: string): string => {
  const compactDate = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactDate) return `${compactDate[1]}-${compactDate[2]}-${compactDate[3]}`;
  const odataDate = value.match(/^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/);
  if (odataDate) {
    const date = new Date(Number(odataDate[1]));
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  }
  return value;
};

const createDirectoryPatient = (record: Record<string, unknown>): Patient | null => {
  const id = getPatientDetailField(record, ['Patnr']);
  if (!id) return null;

  const ageValue = getPatientDetailField(record, ['Age', 'PatientAge']);
  const parsedAge = Number.parseInt(ageValue, 10);
  return {
    id,
    name: getPatientDetailField(record, ['PatName']) || id,
    dob: formatPatientDate(getPatientDetailField(record, ['Birthdt', 'BirthDate', 'Dob'])),
    gender: normalizeGender(getPatientDetailField(record, ['Gender', 'Sex'])),
    bloodType: getPatientDetailField(record, ['BloodType', 'BloodGroup', 'Blutgrp']) || 'N/A',
    allergies: [],
    riskFactors: [],
    lastVisit: '',
    caseNumber: getPatientDetailField(record, ['Falnr', 'CaseNumber']) || undefined,
    age: Number.isNaN(parsedAge) ? undefined : parsedAge,
  };
};

const createVisitPatient = (
  visit: InpatientVisit | OutpatientVisit,
  attendingPhysician?: string,
): Patient => ({
  id: visit.patientId,
  name: visit.patientName || visit.patientId,
  dob: 'patientDob' in visit ? visit.patientDob : '',
  gender: normalizeGender('patientGender' in visit ? visit.patientGender : ''),
  bloodType: 'N/A',
  allergies: [],
  riskFactors: [],
  caseType: 'admissionDate' in visit ? 'Inpatient' : 'Outpatient',
  caseDepartment: 'dateTime' in visit ? visit.department : undefined,
  ward: 'admissionDate' in visit ? visit.ward : undefined,
  room: 'admissionDate' in visit ? visit.room : undefined,
  bed: 'admissionDate' in visit ? visit.bed : undefined,
  attendingPhysician: 'admissionDate' in visit ? attendingPhysician : undefined,
  lastVisit: 'admissionDate' in visit ? visit.admissionDate : visit.dateTime,
  caseNumber: visit.caseNumber,
  age: Number.parseInt(visit.age, 10) || undefined,
});

const App: React.FC = () => {
  const [isAuthenticated, setIsAuthenticated] = useState(() => sapAuthService.isAuthenticated());
  const [currentUser, setCurrentUser] = useState<string | null>(() => {
    const session = sapAuthService.getSession();
    // Use the raw SAP username (not displayName) so it matches what is stored in SAP.
    // displayName is for UI display only and may contain prefixes like "Dr.".
    return session ? session.username : null;
  });
  const [selectedInstitution, setSelectedInstitution] = useState<SapInstitution | null>(() => sapAuthService.getSelectedInstitution());
  const [institutionPatientDetails, setInstitutionPatientDetails] = useState<Array<Record<string, unknown>>>(() => {
    const institution = sapAuthService.getSelectedInstitution();
    return institution ? sapAuthService.getPatientDetailsForInstitution(institution.id) || [] : [];
  });
  const [patientDirectoryError, setPatientDirectoryError] = useState<string | null>(null);
  const [patientDirectoryRequestVersion, setPatientDirectoryRequestVersion] = useState(0);
  const [institutions, setInstitutions] = useState<SapInstitution[]>([]);
  const [institutionSelectorOpen, setInstitutionSelectorOpen] = useState(() => sapAuthService.isAuthenticated() && !sapAuthService.getSelectedInstitution());
  const [institutionsLoading, setInstitutionsLoading] = useState(false);
  const [institutionsError, setInstitutionsError] = useState<string | null>(null);
  const [institutionRequestVersion, setInstitutionRequestVersion] = useState(0);
  const [activeView, setActiveView] = useState<ViewType>(ViewType.DASHBOARD);
  const [previousView, setPreviousView] = useState<ViewType>(ViewType.DASHBOARD);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(MOCK_PATIENTS[0]);
  const [selectedCaseNumber, setSelectedCaseNumber] = useState(() =>
    getDefaultCaseNumber(MOCK_PATIENTS[0]),
  );
  const [profileState, setProfileState] = useState(() => physicianProfileService.getProfile());
  const [inpatientVisits, setInpatientVisits] = useState<InpatientVisit[]>([]);
  const [outpatientVisits, setOutpatientVisits] = useState<OutpatientVisit[]>([]);
  const [activePatientsLoading, setActivePatientsLoading] = useState(false);
  const [activePatientsErrors, setActivePatientsErrors] = useState<string[]>([]);
  const [patientFilter, setPatientFilter] = useState<'All' | 'Inpatient' | 'Outpatient'>('All');
  const [patientDetailsLoading, setPatientDetailsLoading] = useState(false);
  const [patientDetailsError, setPatientDetailsError] = useState<string | null>(null);
  const [patientCaseHistory, setPatientCaseHistory] = useState<{
    patientId: string;
    institutionId: string;
    cases: PatientCaseSummary[];
  } | null>(null);
  const [patientCaseHistoryLoading, setPatientCaseHistoryLoading] = useState(false);
  const [patientCaseHistoryError, setPatientCaseHistoryError] = useState<string | null>(null);

  useEffect(() => physicianProfileService.subscribe(setProfileState), []);

  useEffect(() => {
    const session = sapAuthService.getSession();
    if (
      !isAuthenticated ||
      !session ||
      session.isDemo ||
      profileState.physician ||
      profileState.isLoading ||
      profileState.error
    ) return;
    void physicianProfileService.fetchProfile();
  }, [isAuthenticated, profileState.physician, profileState.isLoading, profileState.error]);

  useEffect(() => {
    if (selectedPatient) {
      setSelectedCaseNumber(getDefaultCaseNumber(selectedPatient));
    } else {
      setSelectedCaseNumber('');
    }
  }, [selectedPatient?.id, selectedPatient?.caseNumber]);

  useEffect(() => {
    const session = sapAuthService.getSession();
    if (
      activeView !== ViewType.PATIENT_DATA ||
      !selectedPatient ||
      !session ||
      session.isDemo ||
      !selectedInstitution
    ) {
      setPatientDetailsLoading(false);
      setPatientDetailsError(null);
      return;
    }

    let active = true;
    const patientId = selectedPatient.id;
    setPatientDetailsLoading(true);
    setPatientDetailsError(null);

    patientDetailsService.fetchForPatient(selectedInstitution.id, patientId)
      .then((details) => {
        if (active) {
          setSelectedPatient((current) => (
            current?.id === patientId ? { ...current, ...details } : current
          ));
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setPatientDetailsError(error instanceof Error
            ? error.message
            : 'Unable to load patient allergies and risk factors.');
        }
      })
      .finally(() => {
        if (active) setPatientDetailsLoading(false);
      });

    return () => { active = false; };
  }, [activeView, selectedPatient?.id, selectedInstitution?.id]);

  useEffect(() => {
    const session = sapAuthService.getSession();
    if (
      activeView !== ViewType.PATIENT_DATA ||
      !selectedPatient ||
      !session ||
      session.isDemo
    ) {
      setPatientCaseHistoryLoading(false);
      setPatientCaseHistoryError(null);
      return;
    }

    if (!selectedInstitution) {
      setPatientCaseHistoryLoading(false);
      setPatientCaseHistoryError('Select an institution to load patient case history.');
      return;
    }

    let active = true;
    const patient = selectedPatient;
    const institutionId = selectedInstitution.id;
    setPatientCaseHistoryLoading(true);
    setPatientCaseHistoryError(null);

    caseDetailService.fetchForPatient(institutionId, patient.id)
      .then((records) => {
        if (!active) return;
        const existingCases = getPatientCases(patient);
        const cases: PatientCaseSummary[] = records.map((record) => {
          const existing = existingCases.find((item) => item.caseNumber === record.caseNumber);
          return {
            caseNumber: record.caseNumber,
            caseType: record.caseType || existing?.caseType || patient.caseType || 'Outpatient',
            department: record.department ?? existing?.department ?? '',
            admissionDate: record.admissionDate ?? existing?.admissionDate ?? '',
            visitDateTime: record.visitDateTime ?? existing?.visitDateTime,
            status: record.status || existing?.status || (record.caseNumber === patient.caseNumber ? 'Active' : 'Closed'),
            diagnosis: '',
            physician: record.physician ?? existing?.physician ?? '',
            wardBed: record.wardBed ?? existing?.wardBed ?? '',
          };
        });

        setPatientCaseHistory({ patientId: patient.id, institutionId, cases });
        setSelectedCaseNumber((current) => {
          if (cases.some((patientCase) => patientCase.caseNumber === current)) return current;
          return cases.find((patientCase) => patientCase.caseNumber === patient.caseNumber)?.caseNumber
            || cases[0]?.caseNumber
            || current;
        });
      })
      .catch((error: unknown) => {
        if (active) {
          setPatientCaseHistoryError(error instanceof Error
            ? error.message
            : 'Unable to load patient case history from SAP.');
        }
      })
      .finally(() => {
        if (active) setPatientCaseHistoryLoading(false);
      });

    return () => { active = false; };
  }, [activeView, selectedPatient?.id, selectedInstitution?.id]);

  useEffect(() => {
    const session = sapAuthService.getSession();
    if (
      activeView !== ViewType.MY_PATIENTS ||
      !isAuthenticated ||
      !session ||
      session.isDemo ||
      !selectedInstitution ||
      profileState.isLoading
    ) return;
    if (!profileState.physician && !profileState.error) return;

    const physicianId = profileState.physician?.physicianId.trim();
    if (!physicianId || physicianId.toLowerCase() === session.username.toLowerCase()) {
      setInpatientVisits([]);
      setOutpatientVisits([]);
      setActivePatientsLoading(false);
      setActivePatientsErrors(['Unable to determine the SAP PhysicianId from the physician profile.']);
      return;
    }

    let active = true;
    setActivePatientsLoading(true);
    setActivePatientsErrors([]);

    Promise.allSettled([
      inpatientVisitService.fetchForPhysician(physicianId, selectedInstitution.id),
      outpatientVisitService.fetchForPhysician(physicianId, selectedInstitution.id),
    ]).then(([inpatientResult, outpatientResult]) => {
      if (!active) return;

      const errors: string[] = [];
      if (inpatientResult.status === 'fulfilled') {
        setInpatientVisits(inpatientResult.value);
      } else {
        setInpatientVisits([]);
        errors.push(inpatientResult.reason instanceof Error
          ? inpatientResult.reason.message
          : 'Unable to load inpatient visits.');
      }

      if (outpatientResult.status === 'fulfilled') {
        setOutpatientVisits(outpatientResult.value);
      } else {
        setOutpatientVisits([]);
        errors.push(outpatientResult.reason instanceof Error
          ? outpatientResult.reason.message
          : 'Unable to load outpatient visits.');
      }
      setActivePatientsErrors(errors);
    }).finally(() => {
      if (active) setActivePatientsLoading(false);
    });

    return () => { active = false; };
  }, [
    activeView,
    isAuthenticated,
    selectedInstitution?.id,
    profileState.physician?.physicianId,
    profileState.isLoading,
    profileState.error,
  ]);

  const handleLogin = (user: string) => { 
    setCurrentUser(user); 
    setSelectedInstitution(sapAuthService.getSelectedInstitution());
    setIsAuthenticated(true);
    setInstitutionSelectorOpen(!sapAuthService.getSelectedInstitution());
    // fetchProfile with no argument — it reads session.username internally,
    // which is the raw SAP user ID (e.g. "JOHN"), not the display name.
    physicianProfileService.fetchProfile();
  };
  useEffect(() => {
    if (!isAuthenticated) return;
    const session = sapAuthService.getSession();
    if (!session) return;

    let active = true;
    if (!sapAuthService.getSelectedInstitution()) setInstitutionSelectorOpen(true);
    setInstitutionsLoading(true);
    setInstitutionsError(null);
    institutionService.fetchForUser(session.username)
      .then((results) => {
        if (active) setInstitutions(results);
      })
      .catch((error: unknown) => {
        if (active) setInstitutionsError(error instanceof Error ? error.message : 'Unable to load institutions.');
      })
      .finally(() => {
        if (active) setInstitutionsLoading(false);
      });

    return () => { active = false; };
  }, [isAuthenticated, institutionRequestVersion]);

  useEffect(() => {
    const session = sapAuthService.getSession();
    if (!isAuthenticated || !session || session.isDemo || !selectedInstitution) {
      setPatientDirectoryError(null);
      return;
    }

    const institutionId = selectedInstitution.id;
    const cachedDetails = sapAuthService.getPatientDetailsForInstitution(institutionId);
    if (cachedDetails !== null) {
    setInstitutionPatientDetails(cachedDetails);
      setPatientDirectoryError(null);
      return;
    }

    let active = true;
    setPatientDirectoryError(null);
    patientDetailsService.fetchForInstitution(institutionId)
      .then((details) => {
        if (!active) return;
        sapAuthService.setPatientDetailsForInstitution(institutionId, details);
        setInstitutionPatientDetails(details);
      })
      .catch((error: unknown) => {
        if (active) {
          setPatientDirectoryError(error instanceof Error
            ? error.message
            : 'Unable to load patients from SAP.');
        }
      });

    return () => { active = false; };
  }, [isAuthenticated, selectedInstitution?.id, patientDirectoryRequestVersion]);

  const patientSearchPatients = useMemo(() => {
    const session = sapAuthService.getSession();
    if (!session || session.isDemo || !selectedInstitution) return MOCK_PATIENTS;
    return institutionPatientDetails
      .map(createDirectoryPatient)
      .filter((patient): patient is Patient => patient !== null);
  }, [isAuthenticated, selectedInstitution?.id, institutionPatientDetails]);

  const handleInstitutionSelection = (institution: SapInstitution) => {
    sapAuthService.setSelectedInstitution(institution);
    setInstitutionPatientDetails(sapAuthService.getPatientDetailsForInstitution(institution.id) || []);
    setPatientDirectoryError(null);
    setSelectedInstitution(institution);
    setInstitutionSelectorOpen(false);
  };

  const openInstitutionSelector = () => {
    setInstitutionSelectorOpen(true);
    if (institutions.length === 0) setInstitutionRequestVersion((version) => version + 1);
  };

  const handleLogout = () => { 
    sapAuthService.logout();
    physicianProfileService.clearProfile();
    setIsAuthenticated(false); 
    setCurrentUser(null); 
    setSelectedInstitution(null);
    setInstitutionPatientDetails([]);
    setPatientDirectoryError(null);
    setInstitutionSelectorOpen(false);
    setActiveView(ViewType.DASHBOARD); 
  };

  if (!isAuthenticated) return <Login onLogin={handleLogin} />;

  const handlePatientSelection = (patient: Patient) => { 
    setPreviousView(activeView);
    setSelectedCaseNumber(getDefaultCaseNumber(patient));
    setSelectedPatient(patient); 
    setActiveView(ViewType.PATIENT_DATA); 
  };

  const handleLayoutPatientSelection = (patient: Patient) => {
    setSelectedCaseNumber(getDefaultCaseNumber(patient));
    setSelectedPatient(patient);
  };

  const localPatientCases = selectedPatient ? getPatientCases(selectedPatient) : [];
  const hasLoadedPatientCaseHistory = !!selectedPatient &&
    patientCaseHistory?.patientId === selectedPatient.id &&
    patientCaseHistory.institutionId === selectedInstitution?.id;
  const patientCases = hasLoadedPatientCaseHistory
    ? patientCaseHistory.cases
    : localPatientCases;

  const renderContent = () => {
    switch (activeView) {
      case ViewType.DASHBOARD: return <Dashboard setView={setActiveView} onPatientSelect={handlePatientSelection} selectedInstitution={selectedInstitution} />;
      case ViewType.PATIENT_DATA: return selectedPatient ? (
        <>
          {patientDetailsLoading && (
            <p role="status" className="px-4 py-2 text-sm text-slate-500">
              Loading allergies and risk factors from SAP...
            </p>
          )}
          {patientDetailsError && (
            <div role="alert" className="mx-4 my-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {patientDetailsError}
            </div>
          )}
          {patientCaseHistoryLoading && (
            <p role="status" className="px-4 py-2 text-sm text-slate-500">
              Loading case history from SAP...
            </p>
          )}
          {patientCaseHistoryError && (
            <div role="alert" className="mx-4 my-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {patientCaseHistoryError}
            </div>
          )}
          <PatientData
            patient={selectedPatient}
            selectedCaseNumber={selectedCaseNumber}
            selectedInstitution={selectedInstitution}
            patientCases={patientCases}
            onBack={() => setActiveView(previousView)}
          />
        </>
      ) : null;
      case ViewType.AGENDA: return <AgendaView onPatientSelect={handlePatientSelection} selectedInstitution={selectedInstitution} />;
      case ViewType.DOCTORS: return <DoctorsView doctors={MOCK_DOCTORS} />;
      case ViewType.PROFILE: return <ProfileView />;
      case ViewType.MY_PATIENTS: {
        const session = sapAuthService.getSession();
        const isLiveSapSession = !!session && !session.isDemo;
        const activePatients: ActivePatientRecord[] = isLiveSapSession
          ? [
              ...inpatientVisits.map((visit) => ({
                ...createVisitPatient(visit, profileState.physician?.fullName),
                recordId: visit.id,
                caseNumber: visit.caseNumber,
                caseType: 'Inpatient' as const,
                diagnosis: visit.diagnosis || '—',
                location: [
                  visit.ward && `Ward: ${visit.ward}`,
                  visit.room && `Room ${visit.room}`,
                  visit.bed && `Bed ${visit.bed}`,
                ].filter(Boolean).join(' · ') || 'Inpatient',
                visitDateTime: [visit.admissionDate, visit.admissionTime].filter(Boolean).join(' · '),
                displayAge: visit.age ? `${visit.age}Y` : undefined,
              })),
              ...outpatientVisits.map((visit) => ({
                ...createVisitPatient(visit, profileState.physician?.fullName),
                recordId: visit.id,
                caseNumber: visit.caseNumber,
                caseType: 'Outpatient' as const,
                diagnosis: visit.diagnosis || '—',
                location: 'Outpatient Clinic',
                visitDateTime: visit.dateTime,
                status: visit.status,
                displayAge: visit.age ? `${visit.age}Y` : undefined,
              })),
            ].filter((patient) => patientFilter === 'All' || patient.caseType === patientFilter)
          : MOCK_PATIENTS.map((patient) => {
              const inpatient = MOCK_INPATIENT_LIST.find((item) => item.patientId === patient.id);
              const patientEncounters = MOCK_ENCOUNTERS[patient.id] || [];
              const allDiagnoses = new Set<string>();
              if (inpatient) allDiagnoses.add(inpatient.diagnosis);
              patientEncounters.forEach((encounter) => allDiagnoses.add(encounter.diagnosis));

              return {
                ...patient,
                recordId: patient.id,
                caseNumber: inpatient ? inpatient.id : (patientEncounters[0]?.caseNumber || '2000000000'),
                caseType: inpatient ? 'Inpatient' as const : 'Outpatient' as const,
                diagnosis: allDiagnoses.size > 0 ? Array.from(allDiagnoses).join(', ') : 'Routine Checkup',
                location: inpatient ? `Ward: ${inpatient.nursingUnit} (Room ${inpatient.room})` : 'Clinic Cardiology',
              };
            }).filter((patient) => patientFilter === 'All' || patient.caseType === patientFilter);
        const waitingForProfile = isLiveSapSession && !!selectedInstitution && profileState.isLoading;

        return (
          <div className="space-y-4 sm:space-y-6 animate-in fade-in duration-500 max-w-full">
            <div className="flex flex-col gap-3 sm:gap-4">
              <h2 className="text-xl sm:text-2xl font-semibold text-slate-800 tracking-tight">Active Patients</h2>

              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar bg-white p-1.5 rounded-xl border border-slate-200 shadow-sm w-full sm:w-auto">
                <div className="flex items-center gap-2 px-2 sm:px-3 text-slate-400 shrink-0">
                  <Filter size={14} />
                  <span className="text-[9px] font-semibold uppercase tracking-widest">Filter</span>
                </div>
                {(['All', 'Inpatient', 'Outpatient'] as const).map(f => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setPatientFilter(f)}
                    className={`shrink-0 px-3 sm:px-4 py-1.5 rounded-lg text-[9px] font-semibold uppercase tracking-widest transition-all ${patientFilter === f ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:bg-slate-50'}`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {(activePatientsLoading || waitingForProfile) && (
              <p role="status" className="text-sm text-slate-500">Loading active patient visits...</p>
            )}
            {activePatientsErrors.map((error, index) => (
              <p key={`${index}-${error}`} role="alert" className="text-sm text-rose-600">{error}</p>
            ))}

            <div className="md:hidden bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden divide-y divide-slate-100">
              {activePatients.length > 0 ? activePatients.map(p => (
                <button
                  key={p.recordId}
                  type="button"
                  onClick={() => handlePatientSelection(p)}
                  className="w-full text-left p-4 hover:bg-emerald-50/50 active:bg-emerald-50 transition-colors"
                >
                  <div className="flex items-start gap-3">
                    <div className={`p-2 rounded-lg shrink-0 ${p.caseType === 'Inpatient' ? 'bg-orange-50 text-orange-600' : 'bg-emerald-50 text-emerald-600'}`}>
                      {p.caseType === 'Inpatient' ? <Bed size={14} /> : <Activity size={14} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-slate-800 text-sm truncate">{p.name}</div>
                        <ChevronRight size={16} className="text-slate-300 shrink-0 mt-0.5" />
                      </div>
                      <div className="text-[9px] text-slate-400 font-semibold uppercase tracking-widest mt-1">
                        {p.id}{p.dob && ` • DOB ${p.dob}`}{(p.displayAge || p.dob) && ` • ${p.displayAge || `${calculateAge(p.dob)}Y`}`}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <span className="text-[10px] font-bold text-slate-700 font-mono">{p.caseNumber || '—'}</span>
                        <span className={`text-[8px] font-bold uppercase px-2 py-0.5 rounded border ${p.caseType === 'Inpatient' ? 'bg-orange-100 text-orange-600 border-orange-200' : 'bg-emerald-100 text-emerald-600 border-emerald-200'}`}>
                          {p.caseType}
                        </span>
                        {p.status && <span className="text-[9px] text-slate-500">{p.status}</span>}
                      </div>
                      {p.visitDateTime && (
                        <div className="flex items-center gap-1 mt-2 text-[10px] text-slate-500">
                          <Clock size={11} className="text-slate-300" />
                          {p.visitDateTime}
                        </div>
                      )}
                      <div className="flex items-start gap-2 mt-2 text-[10px] text-slate-600">
                        <MapPin size={12} className="text-slate-300 shrink-0 mt-0.5" />
                        <span className="font-medium uppercase tracking-wider">{p.location}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-2 line-clamp-2">{p.diagnosis}</p>
                    </div>
                  </div>
                </button>
              )) : (
                <div className="py-16 px-4 text-center">
                  <Search size={40} className="mx-auto mb-3 text-slate-100" />
                  <p className="text-sm font-semibold text-slate-300 uppercase tracking-widest">No patients found</p>
                </div>
              )}
            </div>

            <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[900px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200">
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Patient Name</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Case Number</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Location / Unit</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Type</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Diagnosis</th>
                      <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activePatients.map(p => (
                      <tr key={p.recordId} onClick={() => handlePatientSelection(p)} className="hover:bg-emerald-50/50 transition-colors cursor-pointer group">
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <div className={`p-2 rounded-lg ${p.caseType === 'Inpatient' ? 'bg-orange-50 text-orange-600' : 'bg-emerald-50 text-emerald-600'}`}>
                              {p.caseType === 'Inpatient' ? <Bed size={14} /> : <Activity size={14} />}
                            </div>
                            <div>
                              <div className="text-sm font-bold text-slate-800 group-hover:text-emerald-600 transition-colors">{p.name}</div>
                              <div className="text-[9px] text-slate-400 font-semibold uppercase tracking-widest mt-0.5">
                                ID: {p.id}{p.dob && ` • DOB: ${p.dob}`}{(p.displayAge || p.dob) && ` • ${p.displayAge || `${calculateAge(p.dob)}Y`}`}
                                {p.visitDateTime && <span className="block mt-1">{p.visitDateTime}</span>}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span className="text-[11px] font-bold text-slate-700 font-mono">{p.caseNumber || '—'}</span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2">
                            <MapPin size={12} className="text-slate-300" />
                            <span className="text-[10px] font-semibold text-slate-600 uppercase tracking-widest">{p.location}</span>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span className={`text-[8px] font-bold uppercase px-2 py-0.5 rounded border ${p.caseType === 'Inpatient' ? 'bg-orange-100 text-orange-600 border-orange-200' : 'bg-emerald-100 text-emerald-600 border-emerald-200'}`}>
                            {p.caseType}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="text-[11px] font-medium text-slate-600 max-w-[300px]">
                            {p.diagnosis}
                            {p.status && <div className="text-[9px] text-slate-400 mt-1">{p.status}</div>}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <button className="p-2 text-slate-300 group-hover:text-emerald-600 transition-colors">
                            <ChevronRight size={18} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {activePatients.length === 0 && (
                <div className="py-20 text-center">
                  <Search size={48} className="mx-auto mb-4 text-slate-100" />
                  <p className="text-sm font-semibold text-slate-300 uppercase tracking-widest">No patients found matching the filter</p>
                </div>
              )}
            </div>
          </div>
        );
      }
      default: return <Dashboard setView={setActiveView} onPatientSelect={handlePatientSelection} selectedInstitution={selectedInstitution} />;
    }
  };

  return (
    <>
      <Layout
        activeView={activeView}
        setView={setActiveView}
        selectedPatient={selectedPatient}
        setSelectedPatient={handleLayoutPatientSelection}
        patients={patientSearchPatients}
        onLogout={handleLogout}
        selectedCaseNumber={selectedCaseNumber}
        onCaseChange={setSelectedCaseNumber}
        patientCases={patientCases}
        currentUser={currentUser}
        selectedInstitution={selectedInstitution}
        onChangeInstitution={openInstitutionSelector}
        patientDirectoryError={patientDirectoryError}
        onRetryPatientDirectory={() => setPatientDirectoryRequestVersion((version) => version + 1)}
      >
        {renderContent()}
      </Layout>
      <InstitutionSelectorModal
        isOpen={institutionSelectorOpen}
        institutions={institutions}
        selectedInstitution={selectedInstitution}
        isLoading={institutionsLoading}
        error={institutionsError}
        onRetry={() => setInstitutionRequestVersion((version) => version + 1)}
        onSelect={handleInstitutionSelection}
        onClose={() => setInstitutionSelectorOpen(false)}
      />
    </>
  );
};

/* --- DOCTORS VIEW --- */

const DoctorsView = ({ doctors }: { doctors: Doctor[] }) => {
  const [search, setSearch] = useState('');
  const [selectedDept, setSelectedDept] = useState('All');
  const [detailedDoctor, setDetailedDoctor] = useState<Doctor | null>(null);

  const departments = useMemo(() => {
    const depts = new Set(doctors.map(d => d.department));
    return ['All', ...Array.from(depts)];
  }, [doctors]);

  const filteredDoctors = useMemo(() => {
    return doctors.filter(doc => {
      const matchesSearch = doc.name.toLowerCase().includes(search.toLowerCase()) || 
                           doc.specialization.toLowerCase().includes(search.toLowerCase());
      const matchesDept = selectedDept === 'All' || doc.department === selectedDept;
      return matchesSearch && matchesDept;
    });
  }, [doctors, search, selectedDept]);

  if (detailedDoctor) {
    return (
        <div className="space-y-12 animate-in fade-in duration-500">
            <button 
                onClick={() => setDetailedDoctor(null)}
                className="flex items-center gap-3 px-6 py-3 bg-white border border-slate-200 rounded-2xl text-xs font-semibold uppercase tracking-widest hover:bg-slate-50 transition-all shadow-sm"
            >
                <ArrowLeft size={18} /> Back to Directory
            </button>
            
            <div className="bg-brand-800 p-16 rounded-[3rem] text-white flex flex-col md:flex-row items-center gap-12 border-b-8 border-slate-800 shadow-2xl relative overflow-hidden">
                <div className="absolute top-0 right-0 p-16 opacity-5 scale-150">
                   <HeartPulse size={120} />
                </div>
                <img src={detailedDoctor.avatar} className="w-56 h-56 rounded-[2.5rem] border-4 border-slate-800 shadow-2xl relative z-10" alt={detailedDoctor.name} />
                <div className="text-center md:text-left relative z-10">
                  <h2 className="text-5xl font-semibold tracking-tighter leading-none">{detailedDoctor.name}</h2>
                  <div className="text-orange-400 text-sm font-semibold uppercase tracking-[0.4em] mt-4">{detailedDoctor.specialization} & {detailedDoctor.department} Staff</div>
                  <div className="flex flex-wrap gap-5 mt-10 justify-center md:justify-start">
                    <div className="flex items-center gap-3 bg-white/10 backdrop-blur-md px-6 py-3 rounded-2xl text-[10px] font-semibold uppercase tracking-widest border border-white/10"><Phone size={16} className="text-emerald-400" /> Active Registry</div>
                    <div className="flex items-center gap-3 bg-white/10 backdrop-blur-md px-6 py-3 rounded-2xl text-[10px] font-semibold uppercase tracking-widest border border-white/10"><Award size={16} className="text-emerald-400" /> {detailedDoctor.experience} Years Exp.</div>
                  </div>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="bg-white p-12 rounded-[3.5rem] border border-slate-200 shadow-xl shadow-slate-200/5">
                   <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-widest mb-8 flex items-center gap-3"><Award size={24} className="text-emerald-600" /> Professional Credentials</h3>
                   <div className="space-y-6">
                      <div className="flex gap-5 border-l-4 border-emerald-100 pl-6">
                         <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest">Medical Education</span>
                            <p className="text-base font-bold text-slate-700 leading-relaxed mt-1">{detailedDoctor.education}</p>
                         </div>
                      </div>
                      <div className="flex gap-5 border-l-4 border-emerald-100 pl-6">
                         <div>
                            <span className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest">Board Registry</span>
                            <p className="text-base font-bold text-slate-700 leading-relaxed mt-1">Certified Consultant in {detailedDoctor.specialization}</p>
                         </div>
                      </div>
                   </div>
                </div>
                <div className="bg-white p-12 rounded-[3.5rem] border border-slate-200 shadow-xl shadow-slate-200/5">
                   <h3 className="text-sm font-semibold text-slate-900 uppercase tracking-widest mb-8 flex items-center gap-3"><Stethoscope size={24} className="text-emerald-600" /> Clinical Practice Info</h3>
                   <div className="space-y-6">
                      <div className="p-6 bg-slate-50/50 rounded-3xl border border-slate-100">
                         <span className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest block mb-2">Primary Focus</span>
                         <p className="text-sm font-bold text-slate-600 leading-relaxed">{detailedDoctor.clinicalPractice}</p>
                      </div>
                      <div className="p-6 bg-slate-50/50 rounded-3xl border border-slate-100">
                         <span className="text-[9px] font-semibold text-slate-400 uppercase tracking-widest block mb-2">Hospital Affiliation</span>
                         <p className="text-sm font-bold text-slate-900 italic">Physician Portal Medical Center - {detailedDoctor.department} Division</p>
                      </div>
                   </div>
                </div>
            </div>
        </div>
    );
  }

  return (
    <div className="space-y-10 animate-in fade-in duration-500">
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-8">
        <div>
          <h2 className="text-2xl font-semibold text-slate-800 tracking-tight uppercase">Medical Staff</h2>
          <p className="text-xs text-slate-400 font-semibold uppercase tracking-widest mt-1">Institutional Consultant Directory</p>
        </div>
        
        <div className="flex flex-col md:flex-row gap-5 flex-1 max-w-4xl">
           <div className="relative flex-1">
             <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
             <input 
               type="text"
               value={search}
               onChange={(e) => setSearch(e.target.value)}
               placeholder="Search by name or specialization..."
               className="w-full pl-12 pr-4 py-4 bg-white border border-slate-200 rounded-2xl focus:outline-none focus:ring-4 focus:ring-emerald-50 font-bold text-sm shadow-sm"
             />
           </div>
           
           <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-2xl border border-white shadow-inner overflow-x-auto no-scrollbar">
             {departments.map(dept => (
               <button 
                key={dept} 
                onClick={() => setSelectedDept(dept)}
                className={`px-6 py-2 rounded-xl text-[10px] font-semibold uppercase tracking-widest transition-all whitespace-nowrap ${selectedDept === dept ? 'bg-white text-emerald-600 shadow-md' : 'text-slate-400 hover:text-emerald-500'}`}
               >
                 {dept}
               </button>
             ))}
           </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-8">
        {filteredDoctors.length > 0 ? filteredDoctors.map(doc => (
          <div key={doc.id} className="p-6 rounded-3xl border border-slate-200 bg-white hover:border-emerald-300 transition-all shadow-sm hover:shadow-md group relative overflow-hidden flex flex-col h-full">
            <div className="absolute top-0 right-0 p-6 opacity-5 text-slate-200">
              <HeartPulse size={80} />
            </div>
            
            <div className="flex flex-col items-center text-center mb-6 relative z-10">
              <img 
                src={doc.avatar} 
                className="w-20 h-20 rounded-2xl border-4 border-slate-50 shadow-md group-hover:scale-105 transition-transform mb-4" 
                alt={doc.name} 
              />
              <h4 className="font-semibold text-slate-800 text-lg tracking-tight leading-tight">{doc.name}</h4>
              <div className="text-emerald-600 text-[9px] font-semibold uppercase tracking-widest mt-2 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-100">{doc.specialization}</div>
              <div className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest mt-2">{doc.department}</div>
            </div>
            
            <div className="flex-1 space-y-4 bg-slate-50/50 p-5 rounded-2xl border border-slate-100 relative z-10 mb-6">
              <div className="flex items-start gap-3 text-slate-600">
                <div className="p-2 bg-white rounded-xl shadow-sm flex-shrink-0"><Activity size={14} className="text-emerald-600" /></div>
                <div className="flex flex-col items-start">
                    <span className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest">Medical Practice</span>
                    <p className="text-[11px] font-medium text-slate-700 text-left line-clamp-3 leading-relaxed mt-1">
                        {doc.clinicalPractice}
                    </p>
                </div>
              </div>
              <div className="flex items-center gap-3 text-slate-600">
                <div className="p-2 bg-white rounded-xl shadow-sm"><BookOpen size={14} className="text-emerald-600" /></div>
                <div className="flex flex-col items-start"><span className="text-[8px] font-semibold text-slate-400 uppercase tracking-widest">Experience</span><span className="text-[11px] font-medium text-slate-800">{doc.experience} Years Practice</span></div>
              </div>
            </div>
            
            <div className="mt-auto flex justify-center pt-2">
              <button 
                onClick={() => setDetailedDoctor(doc)}
                className="w-full bg-brand-800 text-white py-3 rounded-xl text-[9px] font-semibold uppercase tracking-widest hover:bg-emerald-600 transition-all flex items-center justify-center gap-2 shadow-sm"
              >
                View Full Profile <ChevronRight size={12} />
              </button>
            </div>
          </div>
        )) : (
          <div className="col-span-full py-20 text-center">
            <Search size={48} className="mx-auto mb-4 text-slate-200" />
            <p className="text-sm font-semibold text-slate-300 uppercase tracking-widest">No staff members match your criteria</p>
          </div>
        )}
      </div>
    </div>
  );
};

export default App;

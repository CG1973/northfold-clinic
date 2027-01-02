import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertCircle,
  CalendarOff,
  CheckCircle2,
  Loader2,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import {
  initializeClinicDirectory,
  saveScheduleAndSyncFutureSlots,
  writeAuditLog,
} from '../lib/bookingService';
import { resolveClinicCollectionPaths } from '../lib/clinicCollectionPaths';
import { INITIAL_DOCTORS, INITIAL_SCHEDULES } from '../lib/clinicData';
import { generateSafeId } from '../lib/crypto';
import { formatReadableDate, formatWeekdays, getTodayIST, isSunday } from '../lib/dateUtils';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type { Clinic, Doctor, Holiday, Language, Schedule, SessionType } from '../types';

interface Props {
  clinic?: Clinic;
  doctors: Doctor[];
  schedules: Schedule[];
  holidays: Holiday[];
  lang: Language;
  adminUid: string;
  adminEmail: string | null | undefined;
  onRefresh: () => Promise<void>;
  initialDoctorId?: string | null;
  initialOpenAdd?: boolean;
  onConsumeInitial?: () => void;
}

const WEEKDAY_CHOICES = [
  { val: 1, en: 'Mon', bn: 'সোম' },
  { val: 2, en: 'Tue', bn: 'মঙ্গল' },
  { val: 3, en: 'Wed', bn: 'বুধ' },
  { val: 4, en: 'Thu', bn: 'বৃহঃ' },
  { val: 5, en: 'Fri', bn: 'শুক্র' },
  { val: 6, en: 'Sat', bn: 'শনি' },
];

interface DraftState {
  label: string;
  labelBn: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  displayTime: string;
  displayTimeBn: string;
  maxCapacity: string;
  isEnabled: boolean;
}

export function AdminSchedulesTab({
  clinic,
  doctors,
  schedules,
  holidays,
  lang,
  adminUid,
  adminEmail,
  onRefresh,
  initialDoctorId,
  initialOpenAdd,
  onConsumeInitial,
}: Props) {
  const paths = resolveClinicCollectionPaths(clinic);
  const isLegacy = paths.isLegacyRoot;
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState<string>('all');
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [creatingSession, setCreatingSession] = useState(false);
  const [syncingDefaults, setSyncingDefaults] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Holiday form
  const [hDate, setHDate] = useState(getTodayIST());
  const [hScope, setHScope] = useState<'clinic' | 'doctor'>('clinic');
  const [hDoctorId, setHDoctorId] = useState(
    doctors[0]?.doctorId || (isLegacy ? INITIAL_DOCTORS[0].doctorId : '')
  );
  const [hReason, setHReason] = useState('');
  const [addingHoliday, setAddingHoliday] = useState(false);

  // Add new session form
  const [showAddSession, setShowAddSession] = useState(false);
  const [newSched, setNewSched] = useState({
    doctorId: doctors[0]?.doctorId || (isLegacy ? INITIAL_DOCTORS[0].doctorId : ''),
    label: '',
    labelBn: '',
    sessionType: 'evening' as SessionType,
    weekdays: [1] as number[],
    startTime: '17:30',
    endTime: '20:30',
    displayTime: '5:30 PM',
    maxCapacity: '',
    isEnabled: true,
  });

  useEffect(() => {
    if (doctors.length > 0) {
      if (!newSched.doctorId || !doctors.some((d) => d.doctorId === newSched.doctorId)) {
        setNewSched((prev) => ({ ...prev, doctorId: doctors[0].doctorId }));
      }
      if (!hDoctorId || !doctors.some((d) => d.doctorId === hDoctorId)) {
        setHDoctorId(doctors[0].doctorId);
      }
    }
  }, [doctors, newSched.doctorId, hDoctorId]);

  useEffect(() => {
    if (!initialDoctorId && !initialOpenAdd) return;
    if (initialDoctorId) {
      setSelectedDoctorFilter(initialDoctorId);
      setNewSched((prev) => ({ ...prev, doctorId: initialDoctorId }));
    }
    if (initialOpenAdd) {
      setShowAddSession(true);
    }
    onConsumeInitial?.();
  }, [initialDoctorId, initialOpenAdd, onConsumeInitial]);

  const doctorMap = useMemo(() => {
    const map = new Map<string, Doctor>();
    for (const d of doctors) map.set(d.doctorId, d);
    return map;
  }, [doctors]);

  const missingDoctorsCount = useMemo(() => {
    if (!isLegacy) return 0;
    const existing = new Set(doctors.map((d) => d.doctorId));
    return INITIAL_DOCTORS.filter((d) => !existing.has(d.doctorId)).length;
  }, [doctors, isLegacy]);

  const missingSchedulesCount = useMemo(() => {
    if (!isLegacy) return 0;
    const existing = new Set(schedules.map((s) => s.sessionId));
    return INITIAL_SCHEDULES.filter((s) => !existing.has(s.sessionId)).length;
  }, [schedules, isLegacy]);

  function getDraft(s: Schedule): DraftState {
    return (
      drafts[s.sessionId] || {
        label: s.label,
        labelBn: s.labelBn,
        weekdays: [...s.weekdays],
        startTime: s.startTime,
        endTime: s.endTime,
        displayTime: s.displayTime,
        displayTimeBn: s.displayTimeBn,
        maxCapacity: s.maxCapacity > 0 ? String(s.maxCapacity) : '',
        isEnabled: s.isEnabled,
      }
    );
  }

  function updateDraft(sessionId: string, base: Schedule, patch: Partial<DraftState>) {
    setDrafts((prev) => ({
      ...prev,
      [sessionId]: { ...getDraft(base), ...patch },
    }));
  }

  function toggleWeekday(sessionId: string, base: Schedule, day: number) {
    const current = getDraft(base).weekdays;
    const exists = current.includes(day);
    const next = exists ? current.filter((d) => d !== day) : [...current, day].sort((a, b) => a - b);
    updateDraft(sessionId, base, { weekdays: next });
  }

  async function handleSyncDefaults() {
    setSyncingDefaults(true);
    setStatusBanner(null);
    try {
      const res = await initializeClinicDirectory(adminUid, adminEmail);
      await onRefresh();
      setStatusBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${res.addedDoctors} জন ডাক্তার এবং ${res.addedSchedules} টি ডিফল্ট সেশন Firestore-এ যুক্ত হয়েছে। কোনো সীমা না দিলে স্বয়ংক্রিয়ভাবে ক্রমিক সিরিয়াল চলবে।`
            : `Synced ${res.addedDoctors} doctor(s) and ${res.addedSchedules} default schedule(s) to Firestore. Leaving Max Limit blank allows open sequential booking.`,
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Could not sync default schedules to Firestore.',
      });
    } finally {
      setSyncingDefaults(false);
    }
  }

  async function handleSaveSchedule(s: Schedule) {
    setStatusBanner(null);
    const d = getDraft(s);

    if (!d.label.trim()) {
      setStatusBanner({
        type: 'error',
        message: lang === 'bn' ? 'সেশনের নাম লিখুন।' : 'Please enter a session name.',
      });
      return;
    }
    if (d.weekdays.length === 0) {
      setStatusBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'অন্তত একটি চেম্বার দিন (সোম–শনি) নির্বাচন করুন।'
            : 'Please select at least one weekly chamber day (Monday – Saturday).',
      });
      return;
    }

    const parsedCap = d.maxCapacity.trim() === '' ? 0 : parseInt(d.maxCapacity.trim(), 10);
    if (Number.isNaN(parsedCap) || parsedCap < 0 || parsedCap > 1000) {
      setStatusBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'সর্বোচ্চ রোগী সংখ্যা ০ থেকে ১০০০-এর মধ্যে হতে হবে।'
            : 'Maximum capacity must be a whole number between 0 and 1000.',
      });
      return;
    }

    setSavingId(s.sessionId);
    try {
      const result = await saveScheduleAndSyncFutureSlots({
        clinic,
        sessionId: s.sessionId,
        doctorId: s.doctorId,
        label: d.label,
        labelBn: d.labelBn || d.label,
        sessionType: s.sessionType,
        weekdays: d.weekdays,
        startTime: d.startTime,
        endTime: d.endTime,
        displayTime: d.displayTime,
        displayTimeBn: d.displayTimeBn || d.displayTime,
        maxCapacity: parsedCap,
        isEnabled: d.isEnabled,
        actorUid: adminUid,
        actorEmail: adminEmail,
      });

      await onRefresh();
      // Clear local draft so inputs mirror confirmed Firestore state
      setDrafts((prev) => {
        const copy = { ...prev };
        delete copy[s.sessionId];
        return copy;
      });

      const docName = doctorMap.get(s.doctorId)?.name || s.doctorId;
      if (d.isEnabled) {
        setStatusBanner({
          type: 'success',
          message:
            lang === 'bn'
              ? `${docName} (${d.label}) সংরক্ষিত হয়েছে — ${
                  parsedCap > 0 ? `সর্বোচ্চ সীমা: ${parsedCap}` : 'কোনো সীমা নেই (খোলা সিরিয়াল)'
                }।`
              : `Saved ${docName} (${d.label}) — Booking Open${
                  parsedCap > 0 ? ` (Max limit: ${parsedCap})` : ' (No maximum limit)'
                }.${result.syncedSlots > 0 ? ` Updated ${result.syncedSlots} upcoming slot(s).` : ''}`,
        });
      } else {
        setStatusBanner({
          type: 'success',
          message:
            lang === 'bn'
              ? `${docName} (${d.label}) সাময়িকভাবে বন্ধ রাখা হয়েছে।`
              : `Saved ${docName} (${d.label}) — Booking closed.`,
        });
      }
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Failed to save schedule to Firestore.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain message
      }
      setStatusBanner({ type: 'error', message: msg });
    } finally {
      setSavingId(null);
    }
  }

  async function handleAddSession(e: FormEvent) {
    e.preventDefault();
    setStatusBanner(null);
    if (!newSched.doctorId || newSched.weekdays.length === 0) {
      setStatusBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'একজন ডাক্তার ও অন্তত একটি চেম্বার দিন (সোম–শনি) নির্বাচন করুন।'
            : 'Select a doctor and at least one chamber weekday (Mon–Sat).',
      });
      return;
    }
    if (newSched.label.trim().length < 2 || newSched.displayTime.trim().length < 2) {
      setStatusBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'সেশনের নাম এবং প্রদর্শিত সময় লিখুন (কমপক্ষে ২ অক্ষর)।'
            : 'Session name and display time must each be at least 2 characters.',
      });
      return;
    }
    const sessionId = generateSafeId('sess');
    const parsedCap =
      newSched.maxCapacity.trim() === ''
        ? 0
        : Math.max(0, Math.min(1000, parseInt(newSched.maxCapacity, 10) || 0));

    setCreatingSession(true);
    try {
      await saveScheduleAndSyncFutureSlots({
        clinic,
        sessionId,
        doctorId: newSched.doctorId,
        label: newSched.label.trim(),
        labelBn: newSched.labelBn.trim() || newSched.label.trim(),
        sessionType: newSched.sessionType,
        weekdays: newSched.weekdays,
        startTime: newSched.startTime || '17:30',
        endTime: newSched.endTime || '20:30',
        displayTime: newSched.displayTime.trim(),
        displayTimeBn: newSched.displayTime.trim(),
        maxCapacity: parsedCap,
        isEnabled: newSched.isEnabled,
        actorUid: adminUid,
        actorEmail: adminEmail,
      });
      setShowAddSession(false);
      setNewSched({
        ...newSched,
        label: '',
        labelBn: '',
        maxCapacity: '',
      });
      await onRefresh();
      setStatusBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? 'নতুন সেশন সফলভাবে Firestore-এ তৈরি হয়েছে — এখন রোগীরা বুক করতে পারবেন।'
            : 'New chamber session created and saved in Firestore — patients can now book.',
      });
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Failed to create session.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain message
      }
      setStatusBanner({
        type: 'error',
        message: msg,
      });
    } finally {
      setCreatingSession(false);
    }
  }

  async function handleAddHoliday(e: FormEvent) {
    e.preventDefault();
    setStatusBanner(null);
    if (!hDate || !hReason.trim()) return;
    if (isSunday(hDate)) {
      setStatusBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'রবিবার এমনিতেই ক্লিনিকের সাপ্তাহিক ছুটি।'
            : 'Sunday is already the clinic weekly holiday.',
      });
      return;
    }
    if (hScope === 'doctor' && !hDoctorId) {
      setStatusBanner({
        type: 'error',
        message: lang === 'bn' ? 'একজন ডাক্তার নির্বাচন করুন।' : 'Please select a doctor.',
      });
      return;
    }
    const holidayId = hScope === 'clinic' ? `${hDate}__clinic` : `${hDate}__${hDoctorId}`;
    setAddingHoliday(true);
    try {
      await setDoc(doc(db, paths.holidays, holidayId), {
        ...(isLegacy ? {} : { clinicId: paths.clinicId }),
        holidayId,
        date: hDate,
        scope: hScope,
        ...(hScope === 'doctor' ? { doctorId: hDoctorId } : {}),
        reason: hReason.trim().slice(0, 200),
        reasonBn: hReason.trim().slice(0, 240),
        createdAt: serverTimestamp(),
      });
      await writeAuditLog(
        adminUid,
        adminEmail,
        'DECLARE_HOLIDAY',
        'holiday',
        holidayId,
        `Declared ${hScope} holiday on ${hDate}: ${hReason.trim()}.`,
        clinic
      );
      setHReason('');
      await onRefresh();
      setStatusBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${hDate} তারিখের ছুটি সফলভাবে ঘোষণা করা হয়েছে।`
            : `Holiday declared for ${hDate}.`,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `${paths.holidays}/${holidayId}`);
      } catch (f) {
        setStatusBanner({
          type: 'error',
          message: f instanceof Error ? f.message : 'Failed to declare holiday.',
        });
      }
    } finally {
      setAddingHoliday(false);
    }
  }

  async function handleDeleteHoliday(h: Holiday) {
    try {
      await deleteDoc(doc(db, paths.holidays, h.holidayId));
      await writeAuditLog(
        adminUid,
        adminEmail,
        'REMOVE_HOLIDAY',
        'holiday',
        h.holidayId,
        `Removed holiday on ${h.date}.`,
        clinic
      );
      await onRefresh();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${paths.holidays}/${h.holidayId}`);
    }
  }

  const visibleSchedules = useMemo(() => {
    return schedules
      .filter((s) => selectedDoctorFilter === 'all' || s.doctorId === selectedDoctorFilter)
      .sort((a, b) => {
        const dA = doctorMap.get(a.doctorId)?.displayOrder ?? 99;
        const dB = doctorMap.get(b.doctorId)?.displayOrder ?? 99;
        return dA - dB || a.startTime.localeCompare(b.startTime);
      });
  }, [schedules, selectedDoctorFilter, doctorMap]);

  return (
    <div className="space-y-8">
      {/* Sync Missing Defaults Callout (Legacy Surokkha only) */}
      {isLegacy && (missingDoctorsCount > 0 || missingSchedulesCount > 0) && (
        <div className="bg-white border border-[#9EC0DF] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-base font-bold text-[#0B3B66]">
              {lang === 'bn'
                ? `${missingDoctorsCount} জন ডাক্তার ও ${missingSchedulesCount} টি ডিফল্ট সেশন সিঙ্ক বাকি`
                : `${missingDoctorsCount} doctor(s) & ${missingSchedulesCount} default schedule(s) missing in Firestore`}
            </p>
            <p className="text-xs text-slate-600 mt-1">
              {lang === 'bn'
                ? 'ক্লিক করলে ৯ জন ডাক্তারের প্রোফাইল ও সময়সূচি Firestore-এ সেভ হবে (সর্বোচ্চ সীমা খালি থাকবে — সীমাহীন ক্রমিক বুকিং চালু থাকবে)।'
                : 'Adds only missing doctors and default weekly schedules to Firestore. Existing records are untouched and Max Limit defaults to no limit (0).'}
            </p>
          </div>
          <button
            type="button"
            disabled={syncingDefaults}
            onClick={handleSyncDefaults}
            className="min-h-[44px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            {syncingDefaults && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{lang === 'bn' ? 'ডিফল্ট সময়সূচি সিঙ্ক করুন' : 'Sync Default Schedules'}</span>
          </button>
        </div>
      )}

      {/* Clear Save Feedback Banner */}
      {statusBanner && (
        <div
          className={`rounded-xl border p-4 text-sm flex items-start gap-2.5 ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {statusBanner.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#15803D]" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-700" />
          )}
          <span className="font-medium leading-relaxed">{statusBanner.message}</span>
        </div>
      )}

      {/* Optional Capacity Note */}
      <div className="bg-[#F4F8FC] border border-[#CFE0F2] rounded-xl p-4 text-xs sm:text-sm text-[#0F2238] flex items-start gap-2.5">
        <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#0B3B66]" />
        <p className="leading-relaxed">
          {lang === 'bn'
            ? 'সব ডাক্তারের বুকিং স্বয়ংক্রিয়ভাবে চালু আছে। কোনো সেশনে সর্বোচ্চ রোগী সংখ্যা (Optional Limit) না দিলে সীমা ছাড়াই ক্রমিক সিরিয়াল দেওয়া হবে। শুধুমাত্র প্রয়োজনেই নিচে পরিবর্তন করুন।'
            : 'All doctor schedules work automatically with zero setup. Leaving Max Limit blank (0) accepts sequential bookings with no limit. Only adjust below when you want to close a session or apply an optional limit.'}
        </p>
      </div>

      {/* Header & Doctor Selector */}
      <section className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-[#0F2238]">
              {lang === 'bn' ? 'সময়সূচি ও ক্যাপাসিটি ব্যবস্থাপনা' : 'Schedule & Capacity Management'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {lang === 'bn'
                ? 'যেকোনো ডাক্তার নির্বাচন করে দিন, সময়, সেশনের নাম, সর্বোচ্চ রোগী সংখ্যা ও খোলা/বন্ধ অবস্থা সেভ করুন।'
                : 'Select any doctor to edit weekly days, appointment time, session name, max capacity, and Open/Closed booking status.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by doctor"
              value={selectedDoctorFilter}
              onChange={(e) => setSelectedDoctorFilter(e.target.value)}
              className="min-h-[42px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-[#0F2238]"
            >
              <option value="all">
                {lang === 'bn' ? `সব ডাক্তার (${doctors.length})` : `All Doctors (${doctors.length})`}
              </option>
              {[...doctors]
                .sort((a, b) => a.displayOrder - b.displayOrder)
                .map((d) => (
                  <option key={d.doctorId} value={d.doctorId}>
                    {d.name}
                  </option>
                ))}
            </select>

            <button
              type="button"
              onClick={() => setShowAddSession(!showAddSession)}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-[#0B3B66] hover:bg-[#F4F8FC] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>{lang === 'bn' ? 'নতুন সেশন' : 'Add Session'}</span>
            </button>
          </div>
        </div>

        {/* Add New Session Form */}
        {showAddSession && (
          <form
            onSubmit={handleAddSession}
            className="bg-white border border-[#9EC0DF] rounded-xl p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-[#0B3B66]">
              {lang === 'bn' ? 'নতুন চেম্বার সেশন যোগ করুন' : 'Create New Chamber Session'}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <select
                value={newSched.doctorId}
                onChange={(e) => setNewSched({ ...newSched, doctorId: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              >
                {doctors.map((d) => (
                  <option key={d.doctorId} value={d.doctorId}>
                    {d.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                minLength={2}
                maxLength={100}
                placeholder="Session Name (e.g. Morning Session)"
                value={newSched.label}
                onChange={(e) => setNewSched({ ...newSched, label: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              />
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                placeholder="Display Time (e.g. 11:00 AM)"
                value={newSched.displayTime}
                onChange={(e) => setNewSched({ ...newSched, displayTime: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              />
              <input
                type="number"
                min={0}
                max={1000}
                placeholder="Max Limit (blank = no limit)"
                value={newSched.maxCapacity}
                onChange={(e) => setNewSched({ ...newSched, maxCapacity: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
              />
              <input
                type="time"
                aria-label="Start time"
                value={newSched.startTime}
                onChange={(e) => setNewSched({ ...newSched, startTime: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
              />
              <input
                type="time"
                aria-label="End time"
                value={newSched.endTime}
                onChange={(e) => setNewSched({ ...newSched, endTime: e.target.value })}
                className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {WEEKDAY_CHOICES.map((w) => {
                  const active = newSched.weekdays.includes(w.val);
                  return (
                    <button
                      key={w.val}
                      type="button"
                      onClick={() =>
                        setNewSched((prev) => ({
                          ...prev,
                          weekdays: active
                            ? prev.weekdays.filter((x) => x !== w.val)
                            : [...prev.weekdays, w.val].sort((a, b) => a - b),
                        }))
                      }
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold border ${
                        active
                          ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {lang === 'bn' ? w.bn : w.en}
                    </button>
                  );
                })}
              </div>
              <button
                type="submit"
                disabled={creatingSession}
                className="min-h-[42px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-1.5 disabled:opacity-70"
              >
                {creatingSession && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{lang === 'bn' ? 'সেশন তৈরি করুন' : 'Create Session'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Editable Session Cards */}
        {visibleSchedules.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600 space-y-3">
            {isLegacy ? (
              <p>
                {lang === 'bn'
                  ? 'কোনো সেশন পাওয়া যায়নি। উপরের "ডিফল্ট সময়সূচি সিঙ্ক করুন" বাটনে ক্লিক করুন।'
                  : 'No schedules found in Firestore yet. Click "Sync Default Schedules" above to populate the 9 doctors and their weekly chamber timings.'}
              </p>
            ) : doctors.length === 0 ? (
              <p>
                {lang === 'bn'
                  ? 'সময়সূচি যোগ করার আগে প্রথমে "ডাক্তারগণ" ট্যাব থেকে অন্তত একজন ডাক্তার যোগ করুন।'
                  : 'Add at least one doctor in the "Doctors" tab first before creating chamber schedules.'}
              </p>
            ) : (
              <>
                <p>
                  {lang === 'bn'
                    ? 'এই ক্লিনিকের ডাক্তারদের চেম্বারের দিন ও সময় এখনও সেট করা হয়নি। নিচের বাটনে ক্লিক করে নতুন সেশন যোগ করুন।'
                    : 'No chamber schedules have been added for this clinic yet. Click below to add weekly days and times for your doctors.'}
                </p>
                <button
                  type="button"
                  onClick={() => setShowAddSession(true)}
                  className="min-h-[42px] px-4 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{lang === 'bn' ? 'প্রথম সেশন যোগ করুন' : 'Add First Session'}</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {visibleSchedules.map((s) => {
              const docObj = doctorMap.get(s.doctorId);
              const draft = getDraft(s);

              return (
                <article
                  key={s.sessionId}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                >
                  {/* Card Header */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <p className="text-xs font-semibold text-[#0E4D85]">
                        {docObj?.specialty || ''}
                      </p>
                      <h3 className="text-base sm:text-lg font-bold text-[#0F2238]">
                        {docObj?.name || s.doctorId}
                        {docObj?.nameBn ? (
                          <span className="text-sm font-normal text-slate-500 ml-2">
                            {docObj.nameBn}
                          </span>
                        ) : null}
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {formatWeekdays(s.weekdays, lang)} · {s.displayTime}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-bold shrink-0 ${
                        draft.isEnabled ? 'text-[#15803D]' : 'text-red-700'
                      }`}
                    >
                      {s.isEnabled
                        ? s.maxCapacity > 0
                          ? lang === 'bn'
                            ? `চালু · সীমা ${s.maxCapacity}`
                            : `OPEN · Max ${s.maxCapacity}`
                          : lang === 'bn'
                          ? 'চালু · সীমা নেই'
                          : 'OPEN · No Limit'
                        : lang === 'bn'
                        ? 'বন্ধ'
                        : 'Closed'}
                    </span>
                  </div>

                  {/* Editable Fields Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {lang === 'bn' ? 'সেশনের নাম' : 'Session Name'}
                      </label>
                      <input
                        type="text"
                        value={draft.label}
                        onChange={(e) => updateDraft(s.sessionId, s, { label: e.target.value })}
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {lang === 'bn' ? 'প্রদর্শিত সময়' : 'Appointment Time'}
                      </label>
                      <input
                        type="text"
                        value={draft.displayTime}
                        onChange={(e) =>
                          updateDraft(s.sessionId, s, {
                            displayTime: e.target.value,
                            displayTimeBn: e.target.value,
                          })
                        }
                        placeholder="e.g. 1:30 PM – 3:00 PM"
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {lang === 'bn' ? 'সর্বোচ্চ সীমা (ঐচ্ছিক)' : 'Max Limit (Optional)'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={1000}
                        value={draft.maxCapacity}
                        placeholder={lang === 'bn' ? 'খালি = সীমা নেই' : 'Blank = No Limit'}
                        onChange={(e) =>
                          updateDraft(s.sessionId, s, { maxCapacity: e.target.value })
                        }
                        className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-mono tabular-nums"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        {lang === 'bn' ? 'বুকিং অবস্থা' : 'Booking Status'}
                      </label>
                      <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg min-h-[42px]">
                        <button
                          type="button"
                          onClick={() => updateDraft(s.sessionId, s, { isEnabled: true })}
                          className={`rounded-md text-xs font-semibold transition-colors ${
                            draft.isEnabled
                              ? 'bg-[#15803D] text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {lang === 'bn' ? 'চালু (Open)' : 'Open'}
                        </button>
                        <button
                          type="button"
                          onClick={() => updateDraft(s.sessionId, s, { isEnabled: false })}
                          className={`rounded-md text-xs font-semibold transition-colors ${
                            !draft.isEnabled
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {lang === 'bn' ? 'বন্ধ (Closed)' : 'Closed'}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Weekly Chamber Days & Time Inputs + Save Button */}
                  <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pt-1">
                    <div className="space-y-1.5">
                      <span className="block text-xs font-semibold text-slate-700">
                        {lang === 'bn' ? 'সাপ্তাহিক চেম্বার দিন (রবিবার বন্ধ)' : 'Weekly Chamber Days (Sunday Closed)'}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAY_CHOICES.map((w) => {
                          const active = draft.weekdays.includes(w.val);
                          return (
                            <button
                              key={w.val}
                              type="button"
                              onClick={() => toggleWeekday(s.sessionId, s, w.val)}
                              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold border transition-colors ${
                                active
                                  ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {lang === 'bn' ? w.bn : w.en}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={savingId === s.sessionId}
                      onClick={() => handleSaveSchedule(s)}
                      className="min-h-[44px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
                    >
                      {savingId === s.sessionId ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Save className="w-4 h-4" />
                      )}
                      <span>
                        {lang === 'bn' ? 'সেভ করুন (Firestore)' : 'Save Schedule & Capacity'}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Declare Holidays */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <CalendarOff className="w-5 h-5 text-[#0B3B66]" />
          <h2 className="text-lg font-bold text-[#0F2238]">
            {lang === 'bn' ? 'ছুটি ঘোষণা (ক্লিনিক / ডাক্তার)' : 'Holiday Declarations'}
          </h2>
        </div>

        <form
          onSubmit={handleAddHoliday}
          className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
        >
          <input
            type="date"
            required
            min={getTodayIST()}
            value={hDate}
            onChange={(e) => setHDate(e.target.value)}
            className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
          />
          <select
            value={hScope}
            onChange={(e) => setHScope(e.target.value as 'clinic' | 'doctor')}
            className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
          >
            <option value="clinic">
              {lang === 'bn' ? 'সম্পূর্ণ ক্লিনিক বন্ধ' : 'Whole Clinic Closed'}
            </option>
            <option value="doctor">
              {lang === 'bn' ? 'নির্দিষ্ট ডাক্তার ছুটি' : 'Specific Doctor Holiday'}
            </option>
          </select>
          {hScope === 'doctor' ? (
            <select
              value={hDoctorId}
              onChange={(e) => setHDoctorId(e.target.value)}
              className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
            >
              {(doctors.length > 0 ? doctors : isLegacy ? INITIAL_DOCTORS : []).map((d) => (
                <option key={d.doctorId} value={d.doctorId}>
                  {d.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="hidden lg:block" />
          )}
          <input
            type="text"
            required
            placeholder={lang === 'bn' ? 'কারণ (যেমন: পুজো ছুটি)' : 'Reason (e.g. Festival Holiday)'}
            value={hReason}
            onChange={(e) => setHReason(e.target.value)}
            className="min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
          />
          <button
            type="submit"
            disabled={addingHoliday}
            className="min-h-[42px] px-4 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85]"
          >
            {lang === 'bn' ? 'ছুটি যোগ করুন' : 'Declare Holiday'}
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          {holidays.length === 0 ? (
            <p className="p-4 text-xs text-slate-500">
              {lang === 'bn' ? 'কোনো ঘোষিত ছুটি নেই।' : 'No declared holidays.'}
            </p>
          ) : (
            [...holidays]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((h) => (
                <div key={h.holidayId} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-bold text-[#0F2238]">
                      {formatReadableDate(h.date, lang)}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {h.scope === 'clinic'
                        ? lang === 'bn'
                          ? 'সম্পূর্ণ ক্লিনিক'
                          : 'Whole Clinic'
                        : doctorMap.get(h.doctorId || '')?.name || h.doctorId}{' '}
                      · {h.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteHoliday(h)}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-red-700 hover:bg-red-50"
                    aria-label="Delete holiday"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
          )}
        </div>
      </section>
    </div>
  );
}

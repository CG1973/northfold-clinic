import { useMemo, useState } from 'react';
import { doc, getDocFromServer } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Database,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {
  initializeClinicDirectory,
  saveScheduleAndSyncFutureSlots,
} from '../lib/bookingService';
import { INITIAL_DOCTORS, INITIAL_SCHEDULES } from '../lib/clinicData';
import { formatWeekdays } from '../lib/dateUtils';
import { db, FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../lib/firebase';
import type { Doctor, Language, Schedule } from '../types';

interface Props {
  user: User;
  doctors: Doctor[];
  schedules: Schedule[];
  lang: Language;
  onRefresh: () => Promise<void>;
  onOpenFullSchedules: () => void;
}

const WEEKDAY_CHOICES = [
  { val: 1, en: 'Mon', bn: 'সোম' },
  { val: 2, en: 'Tue', bn: 'মঙ্গল' },
  { val: 3, en: 'Wed', bn: 'বুধ' },
  { val: 4, en: 'Thu', bn: 'বৃহঃ' },
  { val: 5, en: 'Fri', bn: 'শুক্র' },
  { val: 6, en: 'Sat', bn: 'শনি' },
];

export function AdminSetupWizard({
  user,
  doctors,
  schedules,
  lang,
  onRefresh,
  onOpenFullSchedules,
}: Props) {
  const [syncing, setSyncing] = useState(false);
  const [checkingConn, setCheckingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<{ ok: boolean; detail: string } | null>(null);
  const [syncMessage, setSyncMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [savingSessionId, setSavingSessionId] = useState<string | null>(null);
  const [capDrafts, setCapDrafts] = useState<Record<string, string>>({});
  const [timeDrafts, setTimeDrafts] = useState<Record<string, string>>({});
  const [dayDrafts, setDayDrafts] = useState<Record<string, number[]>>({});

  // Live Firestore-verified metrics (never hardcoded!)
  const syncedCanonicalDoctorIds = useMemo(() => {
    const existingIds = new Set(doctors.map((d) => d.doctorId));
    return INITIAL_DOCTORS.filter((d) => existingIds.has(d.doctorId)).length;
  }, [doctors]);

  const syncedCanonicalScheduleIds = useMemo(() => {
    const existingIds = new Set(schedules.map((s) => s.sessionId));
    return INITIAL_SCHEDULES.filter((s) => existingIds.has(s.sessionId)).length;
  }, [schedules]);

  const configuredCapacityCount = useMemo(
    () => schedules.filter((s) => s.maxCapacity > 0).length,
    [schedules]
  );

  const openConfiguredCount = useMemo(
    () => schedules.filter((s) => s.isEnabled && s.maxCapacity > 0).length,
    [schedules]
  );

  const isAuthOk = Boolean(user && user.uid);
  const isDoctorsSynced = syncedCanonicalDoctorIds === INITIAL_DOCTORS.length && doctors.length >= 9;
  const isSchedulesSynced =
    syncedCanonicalScheduleIds === INITIAL_SCHEDULES.length && schedules.length >= INITIAL_SCHEDULES.length;
  const isCapacitiesConfigured = schedules.length > 0 && configuredCapacityCount === schedules.length;
  const isBookingReady = isAuthOk && isDoctorsSynced && isSchedulesSynced && openConfiguredCount > 0;

  async function handleVerifyConnection() {
    setCheckingConn(true);
    setConnStatus(null);
    const start = performance.now();
    try {
      await getDocFromServer(doc(db, 'clinic_settings', 'main'));
      const ms = Math.round(performance.now() - start);
      setConnStatus({
        ok: true,
        detail:
          lang === 'bn'
            ? `Firestore সংযোগ সক্রিয় (${ms}ms) · প্রোজেক্ট: ${FIREBASE_PROJECT_ID}`
            : `Live Firestore read succeeded (${ms}ms) · Project: ${FIREBASE_PROJECT_ID} · DB: ${FIRESTORE_DATABASE_ID}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnStatus({
        ok: false,
        detail:
          lang === 'bn'
            ? `Firestore সংযোগ ব্যর্থ: ${msg}`
            : `Firestore connection failed: ${msg}`,
      });
    } finally {
      setCheckingConn(false);
    }
  }

  async function handleSyncDoctors() {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const res = await initializeClinicDirectory(user.uid, user.email);
      await onRefresh();
      if (res.addedDoctors === 0 && res.addedSchedules === 0) {
        setSyncMessage({
          type: 'success',
          text:
            lang === 'bn'
              ? 'Firestore-এ ইতিমধ্যেই ৯ জন ডাক্তার ও ১১টি সেশন সিঙ্ক করা আছে। কোনো ডুপ্লিকেট তৈরি হয়নি।'
              : 'All 9 doctors and 11 schedules are already present in Firestore. Zero duplicates created and existing data preserved.',
        });
      } else {
        setSyncMessage({
          type: 'success',
          text:
            lang === 'bn'
              ? `সফলভাবে ${res.addedDoctors} জন ডাক্তার এবং ${res.addedSchedules} টি সেশন Firestore-এ যুক্ত হয়েছে। এখন নিচে Step 3-এ ক্যাপাসিটি সেট করুন।`
              : `Synced ${res.addedDoctors} doctor(s) and ${res.addedSchedules} schedule(s) to Firestore. Proceed to Step 3 below to set patient capacities.`,
        });
      }
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Sync failed.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain error
      }
      setSyncMessage({ type: 'error', text: msg });
    } finally {
      setSyncing(false);
    }
  }

  async function handleQuickSaveSession(s: Schedule) {
    setSyncMessage(null);
    const rawCap = capDrafts[s.sessionId] ?? (s.maxCapacity > 0 ? String(s.maxCapacity) : '');
    const cap = rawCap.trim() === '' ? 0 : parseInt(rawCap.trim(), 10);
    if (Number.isNaN(cap) || cap < 0 || cap > 500) {
      setSyncMessage({
        type: 'error',
        text:
          lang === 'bn'
            ? 'সর্বোচ্চ রোগী সংখ্যা ০ থেকে ৫০০-এর মধ্যে হতে হবে।'
            : 'Capacity must be a whole number between 0 and 500.',
      });
      return;
    }

    const displayTime = (timeDrafts[s.sessionId] ?? s.displayTime).trim() || s.displayTime;
    const weekdays = dayDrafts[s.sessionId] ?? s.weekdays;
    if (weekdays.length === 0) {
      setSyncMessage({
        type: 'error',
        text:
          lang === 'bn'
            ? 'কমপক্ষে একটি চেম্বার দিন নির্বাচন করুন।'
            : 'Please select at least one chamber day before saving.',
      });
      return;
    }

    setSavingSessionId(s.sessionId);
    try {
      await saveScheduleAndSyncFutureSlots({
        sessionId: s.sessionId,
        doctorId: s.doctorId,
        label: s.label,
        labelBn: s.labelBn,
        sessionType: s.sessionType,
        weekdays,
        startTime: s.startTime,
        endTime: s.endTime,
        displayTime,
        displayTimeBn: displayTime,
        maxCapacity: cap,
        isEnabled: cap > 0 ? true : s.isEnabled,
        actorUid: user.uid,
        actorEmail: user.email,
      });
      await onRefresh();
      setSyncMessage({
        type: 'success',
        text:
          lang === 'bn'
            ? `${s.label} Firestore-এ সংরক্ষিত হয়েছে (সর্বোচ্চ রোগী: ${cap})।`
            : `Saved ${s.label} to Firestore (Capacity: ${cap}${cap > 0 ? ', Open for booking' : ', still unconfigured'}).`,
      });
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Save failed.';
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain error
      }
      setSyncMessage({ type: 'error', text: msg });
    } finally {
      setSavingSessionId(null);
    }
  }

  const doctorMap = new Map(doctors.map((d) => [d.doctorId, d]));

  const statusRows = [
    {
      labelBn: '১. অ্যাডমিন লগইন যাচাইকৃত',
      labelEn: 'Admin authenticated',
      ok: isAuthOk,
      detail: user.email || user.uid,
    },
    {
      labelBn: '২. ৯ জন ডাক্তার Firestore-এ সিঙ্ক হয়েছে',
      labelEn: 'Doctors synced',
      ok: isDoctorsSynced,
      detail: `${syncedCanonicalDoctorIds} / ${INITIAL_DOCTORS.length}`,
    },
    {
      labelBn: '৩. সেশন সময়সূচি সংরক্ষিত',
      labelEn: 'Schedules configured',
      ok: isSchedulesSynced,
      detail: `${syncedCanonicalScheduleIds} / ${INITIAL_SCHEDULES.length}`,
    },
    {
      labelBn: '৪. সেশন ক্যাপাসিটি নির্ধারিত',
      labelEn: 'Session capacities configured',
      ok: isCapacitiesConfigured,
      detail: `${configuredCapacityCount} / ${schedules.length || INITIAL_SCHEDULES.length}`,
    },
    {
      labelBn: '৫. অনলাইন বুকিং সিস্টেম চালু',
      labelEn: 'Booking system ready',
      ok: isBookingReady,
      detail: isBookingReady
        ? lang === 'bn'
          ? `${openConfiguredCount}টি সেশন বুকিংয়ের জন্য খোলা`
          : `${openConfiguredCount} session(s) open for live booking`
        : lang === 'bn'
        ? 'সিঙ্ক ও অন্তত ১টি সেশনের ক্যাপাসিটি প্রয়োজন'
        : 'Requires doctors synced + at least 1 open session capacity > 0',
    },
  ];

  return (
    <div className="space-y-6">
      {/* STEP 4: LIVE INITIALIZATION STATUS PANEL */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#0F2238]">
              {lang === 'bn' ? 'ইনিশিয়ালাইজেশন স্ট্যাটাস' : 'Initialization Status'}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {lang === 'bn'
                ? 'সরাসরি Firebase Auth এবং Firestore ডেটাবেস থেকে যাচাইকৃত।'
                : 'Verified live from Firebase Auth and Firestore documents.'}
            </p>
          </div>
          <button
            type="button"
            disabled={checkingConn}
            onClick={handleVerifyConnection}
            className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B3B66] hover:bg-[#F4F8FC] inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-center"
          >
            {checkingConn ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>
              {lang === 'bn' ? 'Firestore সংযোগ পরীক্ষা' : 'Test Firestore Connection'}
            </span>
          </button>
        </div>

        {connStatus && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
              connStatus.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {connStatus.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#15803D]" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            )}
            <span>{connStatus.detail}</span>
          </div>
        )}

        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
          {statusRows.map((row) => (
            <div key={row.labelEn} className="px-4 py-3 flex items-center justify-between gap-4 bg-white">
              <div className="flex items-center gap-2.5 min-w-0">
                {row.ok ? (
                  <CheckCircle2 className="w-5 h-5 text-[#15803D] shrink-0" />
                ) : (
                  <Circle className="w-5 h-5 text-slate-300 shrink-0" />
                )}
                <span className="text-sm font-semibold text-[#0F2238]">
                  {lang === 'bn' ? row.labelBn : row.labelEn}
                </span>
              </div>
              <span
                className={`text-xs font-mono tabular-nums font-semibold text-right shrink-0 ${
                  row.ok ? 'text-[#15803D]' : 'text-amber-700'
                }`}
              >
                {row.detail}
              </span>
            </div>
          ))}
        </div>
      </section>

      {syncMessage && (
        <div
          className={`rounded-xl border p-4 text-sm flex items-start gap-2.5 ${
            syncMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {syncMessage.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-[#15803D]" />
          ) : (
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-700" />
          )}
          <span className="leading-relaxed">{syncMessage.text}</span>
        </div>
      )}

      {/* STEP 1 & STEP 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-[#0B3B66]">
            <ShieldCheck className="w-5 h-5" />
            <h3 className="text-base font-bold">
              {lang === 'bn' ? 'ধাপ ১ — অ্যাডমিন যাচাইকরণ' : 'Step 1 — Admin Authentication'}
            </h3>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            {lang === 'bn'
              ? 'শুধুমাত্র অনুমোদিত ক্লিনিক অ্যাডমিন এই ডেটাবেস সেটআপ এবং ক্যাপাসিটি পরিবর্তন করতে পারবেন। কোনো পাবলিক অ্যাডমিন রেজিস্ট্রেশন নেই।'
              : 'Signed in as the verified clinic administrator. Public admin registration is disabled.'}
          </p>
          <p className="text-xs font-mono text-[#0F2238] bg-[#F4F8FC] border border-slate-200 rounded-lg px-3 py-2 break-all">
            {user.email || user.uid} · UID: {user.uid}
          </p>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[#0B3B66]">
              <Database className="w-5 h-5" />
              <h3 className="text-base font-bold">
                {lang === 'bn'
                  ? 'ধাপ ২ — ক্লিনিক ডেটাবেস সিঙ্ক'
                  : 'Step 2 — Initialize Clinic Database'}
              </h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {lang === 'bn'
                ? 'স্থায়ী আইডি ব্যবহার করে ৯ জন ডাক্তার এবং ১১টি সেশন Firestore-এ সিঙ্ক করুন। একাধিকবার ক্লিক করলেও ডুপ্লিকেট হবে না।'
                : 'Idempotently writes all 9 doctor profiles and 11 schedule records using stable IDs. Repeated syncs never duplicate or overwrite existing records.'}
            </p>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={handleSyncDoctors}
            className="w-full min-h-[46px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-bold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-2"
          >
            {syncing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Database className="w-4 h-4" />
            )}
            <span>
              {lang === 'bn' ? 'ডাক্তার তালিকা Firestore-এ সিঙ্ক করুন' : 'Sync Doctors to Firestore'}
            </span>
          </button>
        </section>
      </div>

      {/* STEP 3: CONFIGURE ALL 9 DOCTORS' SCHEDULES & CAPACITIES */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-[#0F2238]">
              {lang === 'bn'
                ? 'ধাপ ৩ — সময়সূচি ও ক্যাপাসিটি নির্ধারণ'
                : 'Step 3 — Configure Schedules & Capacities'}
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              {lang === 'bn'
                ? 'প্রতিটি ডাক্তারের সেশনের সর্বোচ্চ রোগী সংখ্যা লিখে Save করুন। কোনো স্যাম্পল ক্যাপাসিটি আগে থেকে দেওয়া নেই।'
                : 'Enter maximum patient capacity for each session and click Save. Capacities remain unconfigured until you save a valid number.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenFullSchedules}
            className="text-xs font-bold text-[#0B3B66] underline whitespace-nowrap self-start sm:self-center"
          >
            {lang === 'bn' ? 'বিস্তারিত সময়সূচি ও ছুটি →' : 'Open Full Schedule Manager →'}
          </button>
        </div>

        {schedules.length === 0 ? (
          <div className="p-6 rounded-lg bg-[#F4F8FC] border border-slate-200 text-center text-sm text-slate-600">
            {lang === 'bn'
              ? 'প্রথমে উপরের "Sync Doctors to Firestore" বাটনে ক্লিক করে ৯ জন ডাক্তার ও সেশন যুক্ত করুন।'
              : 'Click "Sync Doctors to Firestore" in Step 2 above first so all 9 doctors and 11 sessions appear here for capacity setup.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
            {schedules
              .slice()
              .sort((a, b) => {
                const dA = doctorMap.get(a.doctorId)?.displayOrder ?? 99;
                const dB = doctorMap.get(b.doctorId)?.displayOrder ?? 99;
                return dA - dB || a.startTime.localeCompare(b.startTime);
              })
              .map((s) => {
                const docObj = doctorMap.get(s.doctorId);
                const rawCap = capDrafts[s.sessionId] ?? (s.maxCapacity > 0 ? String(s.maxCapacity) : '');
                const timeVal = timeDrafts[s.sessionId] ?? s.displayTime;
                const daysVal = dayDrafts[s.sessionId] ?? s.weekdays;

                return (
                  <div
                    key={s.sessionId}
                    className={`p-4 space-y-3 ${s.maxCapacity <= 0 ? 'bg-amber-50/35' : 'bg-white'}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-[#0F2238]">
                          {lang === 'bn'
                            ? docObj?.nameBn || docObj?.name || s.doctorId
                            : docObj?.name || s.doctorId}
                        </p>
                        <p className="text-xs text-slate-600">
                          {lang === 'bn' ? s.labelBn : s.label} · {formatWeekdays(daysVal, lang)}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-bold ${
                          s.maxCapacity > 0 && s.isEnabled ? 'text-[#15803D]' : 'text-amber-700'
                        }`}
                      >
                        {s.maxCapacity > 0 && s.isEnabled
                          ? lang === 'bn'
                            ? `চালু (${s.maxCapacity})`
                            : `OPEN (${s.maxCapacity})`
                          : s.maxCapacity <= 0
                          ? lang === 'bn'
                            ? 'নির্ধারিত নয়'
                            : 'Unconfigured'
                          : lang === 'bn'
                          ? 'বন্ধ'
                          : 'Closed'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                      <div className="md:col-span-5">
                        <span className="block text-[11px] font-medium text-slate-600 mb-1">
                          {lang === 'bn' ? 'চেম্বার দিন' : 'Chamber Days'}
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {WEEKDAY_CHOICES.map((w) => {
                            const active = daysVal.includes(w.val);
                            return (
                              <button
                                key={w.val}
                                type="button"
                                onClick={() =>
                                  setDayDrafts((prev) => {
                                    const next = active
                                      ? daysVal.filter((d) => d !== w.val)
                                      : [...daysVal, w.val].sort((a, b) => a - b);
                                    return { ...prev, [s.sessionId]: next };
                                  })
                                }
                                className={`min-h-[38px] px-2.5 rounded text-[11px] font-semibold border ${
                                  active
                                    ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                                    : 'bg-white text-slate-600 border-slate-300'
                                }`}
                              >
                                {lang === 'bn' ? w.bn : w.en}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          {lang === 'bn' ? 'সময়' : 'Session Time'}
                        </label>
                        <input
                          type="text"
                          value={timeVal}
                          onChange={(e) =>
                            setTimeDrafts((prev) => ({ ...prev, [s.sessionId]: e.target.value }))
                          }
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          {lang === 'bn' ? 'সর্বোচ্চ রোগী' : 'Max Capacity'}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          placeholder="Not set"
                          value={rawCap}
                          onChange={(e) =>
                            setCapDrafts((prev) => ({ ...prev, [s.sessionId]: e.target.value }))
                          }
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <button
                          type="button"
                          disabled={savingSessionId === s.sessionId}
                          onClick={() => handleQuickSaveSession(s)}
                          className="w-full min-h-[38px] px-3 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-1.5"
                        >
                          {savingSessionId === s.sessionId ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          <span>{lang === 'bn' ? 'সেভ' : 'Save'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </section>

      {/* Deployment Note: Cloud Functions vs Live Firestore Transactions */}
      <section className="bg-[#F4F8FC] border border-[#CFE0F2] rounded-xl p-4 text-xs text-[#0F2238] flex items-start gap-2.5">
        <Terminal className="w-4 h-4 text-[#0B3B66] shrink-0 mt-0.5" />
        <div className="space-y-1 leading-relaxed">
          <p className="font-semibold text-[#0B3B66]">
            {lang === 'bn'
              ? 'ব্যাকএন্ড ও সিকিউরিটি তথ্য'
              : 'Live Backend & Cloud Functions Status'}
          </p>
          <p className="text-slate-700">
            {lang === 'bn'
              ? 'এই অ্যাপে এখন সরাসরি Firestore Transactions এবং ডিপ্লয় করা Security Rules দ্বারা অ্যাটমিক সিরিয়াল বুকিং চালু আছে। Firebase Cloud Functions (functions/src/index.ts) ডিপ্লয় করতে Firebase Blaze প্ল্যানে আপগ্রেড করে `firebase deploy --only functions,firestore,hosting` চালান।'
              : 'Live bookings run atomically through Firestore transactions enforced by deployed security rules (`firestore.rules`). To additionally deploy the bundled Cloud Functions (`functions/src/index.ts`), attach billing (Blaze plan) to project `' +
                FIREBASE_PROJECT_ID +
                '` and run `firebase deploy --only functions,firestore,hosting`.'}
          </p>
        </div>
      </section>
    </div>
  );
}

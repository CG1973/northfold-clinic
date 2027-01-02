import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Calendar,
  Camera,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { saveScheduleAndSyncFutureSlots } from '../lib/bookingService';
import { generateSafeId } from '../lib/crypto';
import { formatWeekdays } from '../lib/dateUtils';
import {
  deleteClinicDoctor,
  extractTenantDoctorErrorMessage,
  listClinicDoctors,
  saveClinicDoctor,
  toggleClinicDoctorActive,
} from '../lib/tenantDoctorService';
import type { DoctorPhotoImportDraft } from '../lib/saasServiceInterfaces';
import type { Clinic, Doctor, Language, Schedule, SessionType } from '../types';
import { DoctorPhotoImportModal } from './DoctorPhotoImportModal';

interface Props {
  clinic: Clinic;
  lang: Language;
  adminUid: string;
  adminEmail: string | null | undefined;
  schedules?: Schedule[];
  onSetScheduleForDoctor?: (doctorId: string) => void;
  photoDrafts: DoctorPhotoImportDraft[];
  onAddPhotoDrafts?: (drafts: DoctorPhotoImportDraft[]) => void;
  onRemovePhotoDraft?: (key: string) => void;
  onDoctorsChanged?: () => Promise<void>;
}

const WEEKDAY_CHOICES = [
  { val: 1, en: 'Mon', bn: 'সোম' },
  { val: 2, en: 'Tue', bn: 'মঙ্গল' },
  { val: 3, en: 'Wed', bn: 'বুধ' },
  { val: 4, en: 'Thu', bn: 'বৃহঃ' },
  { val: 5, en: 'Fri', bn: 'শুক্র' },
  { val: 6, en: 'Sat', bn: 'শনি' },
];

interface DoctorFormState {
  doctorId: string;
  name: string;
  nameBn: string;
  specialty: string;
  specialtyBn: string;
  qualifications: string;
  chamberSummary: string;
  chamberSummaryBn: string;
  attachedHospital: string;
  consultationFee: string;
  showFeeToPatients: boolean;
  displayOrder: number;
  isActive: boolean;
  sourceDraftKey: string | null;
  createInitialSchedule: boolean;
  sessionLabel: string;
  sessionType: SessionType;
  weekdays: number[];
  startTime: string;
  endTime: string;
  displayTime: string;
  maxCapacity: string;
}

const EMPTY_FORM: DoctorFormState = {
  doctorId: '',
  name: '',
  nameBn: '',
  specialty: '',
  specialtyBn: '',
  qualifications: '',
  chamberSummary: '',
  chamberSummaryBn: '',
  attachedHospital: '',
  consultationFee: '',
  showFeeToPatients: false,
  displayOrder: 1,
  isActive: true,
  sourceDraftKey: null,
  createInitialSchedule: true,
  sessionLabel: 'Chamber Session',
  sessionType: 'evening',
  weekdays: [1, 2, 3, 4, 5, 6],
  startTime: '17:00',
  endTime: '20:00',
  displayTime: '5:00 PM',
  maxCapacity: '',
};

export function TenantDoctorsManager({
  clinic,
  lang,
  adminUid,
  adminEmail,
  schedules,
  onSetScheduleForDoctor,
  photoDrafts,
  onAddPhotoDrafts,
  onRemovePhotoDraft,
  onDoctorsChanged,
}: Props) {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [isNew, setIsNew] = useState(true);
  const [form, setForm] = useState<DoctorFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [localDrafts, setLocalDrafts] = useState<DoctorPhotoImportDraft[]>([]);
  const [savingAllDrafts, setSavingAllDrafts] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Doctor | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const activeDrafts = onAddPhotoDrafts ? photoDrafts : localDrafts;

  function handleConfirmPhotoDrafts(drafts: DoctorPhotoImportDraft[]) {
    const scoped = drafts.filter((d) => d.clinicId === clinic.clinicId);
    if (!scoped.length) return;
    if (onAddPhotoDrafts) {
      onAddPhotoDrafts(scoped);
    } else {
      setLocalDrafts((prev) => [...scoped, ...prev]);
    }
    setBanner({
      type: 'success',
      message:
        lang === 'bn'
          ? `${scoped.length} জন ডাক্তারের তথ্য ছবি/PDF থেকে আনা হয়েছে। নিচের তালিকা থেকে "সেভ করুন" বা "সব সেভ করুন" ক্লিক করে স্থায়ীভাবে সেভ করুন।`
          : `Imported ${scoped.length} doctor(s) from photo/PDF. Click "Save" or "Save All" below to save them permanently to Firestore.`,
    });
  }

  function removeDraftByKey(key: string) {
    if (onRemovePhotoDraft && onAddPhotoDrafts) {
      onRemovePhotoDraft(key);
    } else {
      setLocalDrafts((prev) => prev.filter((d) => (d.draftId || d.importedAt) !== key));
    }
  }

  const loadDoctors = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await listClinicDoctors(clinic);
      setDoctors(rows);
    } catch (err) {
      setLoadError(extractTenantDoctorErrorMessage(err, clinic.clinicId));
    } finally {
      setLoading(false);
    }
  }, [clinic]);

  useEffect(() => {
    void loadDoctors();
  }, [loadDoctors]);

  function openNewForm() {
    setForm({
      ...EMPTY_FORM,
      displayOrder: doctors.length + 1,
    });
    setIsNew(true);
    setFormError(null);
    setFormOpen(true);
  }

  function openEditForm(doctor: Doctor) {
    setForm({
      ...EMPTY_FORM,
      doctorId: doctor.doctorId,
      name: doctor.name,
      nameBn: doctor.nameBn,
      specialty: doctor.specialty,
      specialtyBn: doctor.specialtyBn,
      qualifications: doctor.qualifications,
      chamberSummary: doctor.chamberSummary || '',
      chamberSummaryBn: doctor.chamberSummaryBn || '',
      attachedHospital: doctor.attachedHospital || '',
      consultationFee:
        typeof doctor.consultationFee === 'number' && doctor.consultationFee > 0
          ? String(doctor.consultationFee)
          : '',
      showFeeToPatients: Boolean(doctor.showFeeToPatients),
      displayOrder: doctor.displayOrder,
      isActive: doctor.isActive,
      sourceDraftKey: null,
      createInitialSchedule: false,
    });
    setIsNew(false);
    setFormError(null);
    setFormOpen(true);
  }

  function openDraftInForm(draft: DoctorPhotoImportDraft) {
    const key = draft.draftId || draft.importedAt;
    const summary =
      draft.visitingHours ||
      (draft.chamberTimings.length > 0 ? draft.chamberTimings.join(' · ') : '');
    const numericFee = draft.consultationFee
      ? String(draft.consultationFee).replace(/[^\d.]/g, '')
      : '';
    setForm({
      ...EMPTY_FORM,
      doctorId: '',
      name: draft.name || '',
      nameBn: '',
      specialty: draft.specialty || '',
      specialtyBn: '',
      qualifications: draft.qualifications || '',
      chamberSummary: summary,
      chamberSummaryBn: '',
      attachedHospital: '',
      consultationFee: numericFee,
      showFeeToPatients: false,
      displayOrder: doctors.length + 1,
      isActive: true,
      sourceDraftKey: key,
      createInitialSchedule: true,
    });
    setIsNew(true);
    setFormError(null);
    setFormOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBanner(null);

    if (isNew && form.createInitialSchedule) {
      if (form.weekdays.length === 0) {
        setFormError(
          lang === 'bn'
            ? 'অনলাইন বুকিং চালু করতে অন্তত একটি চেম্বার দিন (সোম–শনি) নির্বাচন করুন।'
            : 'Select at least one chamber weekday (Mon–Sat) to enable online booking.'
        );
        return;
      }
      if (form.sessionLabel.trim().length < 2 || form.displayTime.trim().length < 2) {
        setFormError(
          lang === 'bn'
            ? 'সেশনের নাম ও প্রদর্শিত সময় লিখুন (কমপক্ষে ২ অক্ষর)।'
            : 'Enter a session name and display time (at least 2 characters each).'
        );
        return;
      }
    }

    setSaving(true);
    try {
      const parsedFee =
        form.consultationFee.trim() === ''
          ? 0
          : Math.max(0, Math.min(100000, Number(form.consultationFee.trim()) || 0));
      const result = await saveClinicDoctor(
        clinic,
        {
          doctorId: isNew ? undefined : form.doctorId,
          name: form.name,
          nameBn: form.nameBn,
          specialty: form.specialty,
          specialtyBn: form.specialtyBn,
          qualifications: form.qualifications,
          chamberSummary: form.chamberSummary,
          chamberSummaryBn: form.chamberSummaryBn,
          attachedHospital: form.attachedHospital,
          consultationFee: parsedFee,
          showFeeToPatients: form.showFeeToPatients,
          displayOrder: form.displayOrder,
          isActive: form.isActive,
        },
        adminUid,
        adminEmail
      );
      if (form.sourceDraftKey) {
        removeDraftByKey(form.sourceDraftKey);
      }

      let scheduleCreated = false;
      let scheduleErrMessage: string | null = null;

      if (isNew && form.createInitialSchedule && form.weekdays.length > 0) {
        const parsedCap =
          form.maxCapacity.trim() === ''
            ? 0
            : Math.max(0, Math.min(1000, parseInt(form.maxCapacity.trim(), 10) || 0));
        try {
          await saveScheduleAndSyncFutureSlots({
            clinic,
            sessionId: generateSafeId('sess'),
            doctorId: result.doctorId,
            label: form.sessionLabel.trim(),
            labelBn: form.sessionLabel.trim(),
            sessionType: form.sessionType,
            weekdays: form.weekdays,
            startTime: form.startTime || '17:00',
            endTime: form.endTime || '20:00',
            displayTime: form.displayTime.trim(),
            displayTimeBn: form.displayTime.trim(),
            maxCapacity: parsedCap,
            isEnabled: true,
            actorUid: adminUid,
            actorEmail: adminEmail,
          });
          scheduleCreated = true;
        } catch (sErr) {
          let raw = sErr instanceof Error ? sErr.message : 'Failed to create initial schedule.';
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.error) raw = parsed.error;
          } catch {
            // plain message
          }
          scheduleErrMessage = raw;
        }
      }

      setFormOpen(false);
      await loadDoctors();
      await onDoctorsChanged?.();

      if (scheduleErrMessage) {
        setBanner({
          type: 'error',
          message:
            lang === 'bn'
              ? `${form.name.trim()} সেভ হয়েছে, কিন্তু চেম্বার সময়সূচি তৈরি হয়নি (${scheduleErrMessage})। অনুগ্রহ করে "সময়সূচি ও ছুটি" ট্যাব থেকে সেশন যোগ করুন।`
              : `${form.name.trim()} was saved, but the initial schedule failed (${scheduleErrMessage}). Please add it under the "Schedules" tab.`,
        });
      } else if (isNew && scheduleCreated) {
        setBanner({
          type: 'success',
          message:
            lang === 'bn'
              ? `${form.name.trim()} এবং চেম্বার সময়সূচি সেভ হয়েছে — এখন রোগীরা বুক করতে পারবেন।`
              : `${form.name.trim()} and chamber schedule saved — patients can now book appointments.`,
        });
      } else if (isNew && !form.createInitialSchedule) {
        setBanner({
          type: 'success',
          message:
            lang === 'bn'
              ? `${form.name.trim()} যোগ করা হয়েছে। বুকিং চালু করতে "সময়সূচি ও ছুটি" ট্যাব থেকে চেম্বার দিন ও সময় সেট করুন।`
              : `${form.name.trim()} added. To accept bookings, set chamber days & time in the "Schedules" tab.`,
        });
      } else {
        setBanner({
          type: 'success',
          message:
            lang === 'bn'
              ? `${form.name.trim()} — ${result.created ? 'নতুন ডাক্তার যোগ করা হয়েছে' : 'তথ্য আপডেট হয়েছে'}।`
              : `${form.name.trim()} — ${result.created ? 'saved to Firestore.' : 'updated in Firestore.'}`,
        });
      }
    } catch (err) {
      setFormError(extractTenantDoctorErrorMessage(err, clinic.clinicId));
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAllDrafts() {
    if (!activeDrafts.length || savingAllDrafts) return;
    setSavingAllDrafts(true);
    setBanner(null);
    let savedCount = 0;
    let skippedCount = 0;
    let orderCursor = doctors.length + 1;
    let firstError: string | null = null;

    try {
      for (const draft of activeDrafts) {
        const key = draft.draftId || draft.importedAt;
        const name = (draft.name || '').trim();
        const specialty = (draft.specialty || '').trim() || 'General Medicine';
        const qualifications = (draft.qualifications || '').trim() || 'MBBS';
        if (name.length < 2) {
          skippedCount++;
          continue;
        }
        const summary =
          draft.visitingHours ||
          (draft.chamberTimings.length > 0 ? draft.chamberTimings.join(' · ') : '');
        try {
          await saveClinicDoctor(
            clinic,
            {
              name,
              specialty,
              qualifications,
              chamberSummary: summary,
              displayOrder: orderCursor++,
              isActive: true,
            },
            adminUid,
            adminEmail
          );
          removeDraftByKey(key);
          savedCount++;
        } catch (err) {
          skippedCount++;
          if (!firstError) {
            firstError = extractTenantDoctorErrorMessage(err, clinic.clinicId);
          }
        }
      }
      await loadDoctors();
      await onDoctorsChanged?.();
      if (savedCount > 0) {
        setBanner({
          type: firstError ? 'error' : 'success',
          message:
            lang === 'bn'
              ? `${savedCount} জন ডাক্তার Firestore-এ সেভ হয়েছে। বুকিং চালু করতে প্রতিটি ডাক্তারের জন্য "সময়সূচি সেট করুন" বাটনে ক্লিক করুন।${skippedCount > 0 ? ` (${skippedCount} জন বাদ পড়েছে${firstError ? `: ${firstError}` : ''})` : ''}`
              : `Saved ${savedCount} doctor(s) to Firestore. Click "Set Chamber Time" on each doctor to enable bookings.${skippedCount > 0 ? ` (${skippedCount} skipped${firstError ? `: ${firstError}` : ''})` : ''}`,
        });
      } else {
        setBanner({
          type: 'error',
          message:
            firstError ||
            (lang === 'bn'
              ? 'কোনো ডাক্তার সেভ করা যায়নি — প্রতিটির পাশে "সেভ করুন" ক্লিক করে তথ্য ঠিক করুন।'
              : 'No drafts could be saved automatically — click "Save" on each item to review details.'),
        });
      }
    } finally {
      setSavingAllDrafts(false);
    }
  }

  async function handleToggleActive(doctor: Doctor) {
    setTogglingId(doctor.doctorId);
    setBanner(null);
    try {
      const nextActive = await toggleClinicDoctorActive(clinic, doctor, adminUid, adminEmail);
      await loadDoctors();
      await onDoctorsChanged?.();
      setBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${doctor.name} — এখন ${nextActive ? 'সক্রিয়' : 'নিষ্ক্রিয়'}।`
            : `${doctor.name} is now ${nextActive ? 'Active' : 'Inactive'}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: extractTenantDoctorErrorMessage(err, clinic.clinicId),
      });
    } finally {
      setTogglingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setBanner(null);
    try {
      await deleteClinicDoctor(clinic, deleteTarget, adminUid, adminEmail);
      const removedName = deleteTarget.name;
      setDeleteTarget(null);
      await loadDoctors();
      await onDoctorsChanged?.();
      setBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${removedName} — মুছে ফেলা হয়েছে।`
            : `Deleted ${removedName}.`,
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: extractTenantDoctorErrorMessage(err, clinic.clinicId),
      });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header & Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-[#0F2238]">
            {lang === 'bn' ? 'ডাক্তারের তালিকা (হাতে লিখে যোগ করুন)' : 'Doctor Management'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {lang === 'bn'
              ? `সব ডাক্তার সরাসরি "${clinic.clinicId}" ক্লিনিকের Firestore-এ সেভ হয় (অন্য ক্লিনিক থেকে সম্পূর্ণ আলাদা)।`
              : `Saved directly under /clinics/${clinic.clinicId}/doctors (strictly isolated from other clinics).`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDoctors()}
            aria-label="Refresh doctors"
            className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setPhotoModalOpen(true)}
            className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Camera className="w-4 h-4" />
            <span>{lang === 'bn' ? 'ছবি / PDF আপলোড করুন' : 'Upload Photo / PDF'}</span>
          </button>
          <button
            type="button"
            onClick={openNewForm}
            className="min-h-[40px] px-4 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold hover:opacity-95 inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'bn' ? 'হাতে লিখে যোগ করুন' : 'Type & Add Doctor'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl border p-3.5 text-xs sm:text-sm flex items-start gap-2.5 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
          )}
          <span className="font-medium leading-relaxed">{banner.message}</span>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-900 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
          <span className="leading-relaxed">{loadError}</span>
        </div>
      )}

      {/* Saved Live Doctors */}
      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>{lang === 'bn' ? 'ডাক্তারের তালিকা লোড হচ্ছে...' : 'Loading doctors...'}</span>
        </div>
      ) : doctors.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center space-y-3">
          <p className="text-sm font-medium text-slate-700">
            {lang === 'bn'
              ? 'এখনও কোনো ডাক্তার যোগ করা হয়নি।'
              : 'No doctors added to this clinic yet.'}
          </p>
          <p className="text-xs text-slate-500">
            {lang === 'bn'
              ? 'হাতে লিখে ডাক্তারের নাম যোগ করুন অথবা ডাক্তারের তালিকার ছবি / PDF আপলোড করুন।'
              : 'Type a doctor name manually or upload a photo/PDF of your doctor list.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={openNewForm}
              className="min-h-[42px] px-4 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>{lang === 'bn' ? 'হাতে লিখে ডাক্তার যোগ করুন' : 'Type & Add Doctor'}</span>
            </button>
            <button
              type="button"
              onClick={() => setPhotoModalOpen(true)}
              className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-[#0F2238] text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Camera className="w-4 h-4" />
              <span>{lang === 'bn' ? 'ছবি / PDF আপলোড করুন' : 'Upload Photo / PDF'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {doctors.map((d) => {
            const docSchedules = schedules ? schedules.filter((s) => s.doctorId === d.doctorId) : [];
            const openSchedules = docSchedules.filter((s) => s.isEnabled);
            const hasSchedulesProp = schedules !== undefined;
            const missingSchedule = hasSchedulesProp && openSchedules.length === 0;

            return (
              <div
                key={d.doctorId}
                className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-[#0E4D85]">
                        {lang === 'bn' && d.specialtyBn ? d.specialtyBn : d.specialty} · #{d.displayOrder}
                      </p>
                      <h3 className="text-sm sm:text-base font-bold text-[#0F2238] mt-0.5 truncate">
                        {d.name}
                      </h3>
                      {d.nameBn && d.nameBn !== d.name && (
                        <p className="text-xs text-slate-600 truncate">{d.nameBn}</p>
                      )}
                    </div>
                    <span
                      className={`text-[11px] font-bold shrink-0 ${
                        d.isActive ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    >
                      {d.isActive
                        ? lang === 'bn'
                          ? 'সক্রিয়'
                          : 'Active'
                        : lang === 'bn'
                        ? 'নিষ্ক্রিয়'
                        : 'Inactive'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 mt-2">{d.qualifications}</p>
                  {d.chamberSummary && (
                    <p className="text-xs text-slate-600 mt-1">{d.chamberSummary}</p>
                  )}
                  {d.attachedHospital && (
                    <p className="text-[11px] text-slate-500 mt-1">{d.attachedHospital}</p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    {typeof d.consultationFee === 'number' && d.consultationFee > 0 ? (
                      <span className="font-semibold text-[#0B3B66] bg-[#F0F6FC] border border-[#CFE0F2] px-2 py-0.5 rounded tabular-nums">
                        {lang === 'bn' ? `ফি: ₹${d.consultationFee}` : `Fee: ₹${d.consultationFee}`}
                      </span>
                    ) : (
                      <span className="text-slate-500 text-[11px]">
                        {lang === 'bn' ? 'ফি সেট করা হয়নি' : 'Fee not set'}
                      </span>
                    )}
                    {typeof d.consultationFee === 'number' && d.consultationFee > 0 && (
                      <span
                        className={`text-[11px] font-medium ${
                          d.showFeeToPatients ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {d.showFeeToPatients
                          ? lang === 'bn'
                            ? 'রোগীরা দেখতে পাবে'
                            : 'Visible to patients'
                          : lang === 'bn'
                          ? 'রোগীদের কাছে গোপন'
                          : 'Hidden from patients'}
                      </span>
                    )}
                  </div>

                  {/* Schedule Status Banner */}
                  {hasSchedulesProp && (
                    missingSchedule ? (
                      <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 flex flex-col gap-2">
                        <div className="flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                          <span className="font-medium leading-snug">
                            {docSchedules.length === 0
                              ? lang === 'bn'
                                ? 'কোনো চেম্বার সময়সূচি সেট করা নেই — রোগীরা বুক করতে পারবে না।'
                                : 'No booking schedule set yet — patients cannot book until chamber days & time are added.'
                              : lang === 'bn'
                              ? 'এই ডাক্তারের সব সেশন বর্তমানে বন্ধ আছে।'
                              : 'All sessions for this doctor are currently closed.'}
                          </span>
                        </div>
                        {onSetScheduleForDoctor && (
                          <button
                            type="button"
                            onClick={() => onSetScheduleForDoctor(d.doctorId)}
                            className="self-start min-h-[32px] px-2.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                          >
                            <Calendar className="w-3.5 h-3.5" />
                            <span>
                              {lang === 'bn' ? 'সময়সূচি সেট করুন' : 'Set Chamber Time'}
                            </span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-2 text-[11px] text-emerald-900 space-y-0.5">
                        <p className="font-semibold">
                          {lang === 'bn'
                            ? `বুকিং চালু (${openSchedules.length} টি সেশন)`
                            : `Booking Open (${openSchedules.length} session${openSchedules.length > 1 ? 's' : ''})`}
                        </p>
                        {openSchedules.slice(0, 2).map((s) => (
                          <p key={s.sessionId} className="text-emerald-800 truncate">
                            {formatWeekdays(s.weekdays, lang)} · {s.displayTime}
                          </p>
                        ))}
                      </div>
                    )
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => openEditForm(d)}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'এডিট' : 'Edit'}</span>
                  </button>
                <button
                  type="button"
                  disabled={togglingId === d.doctorId}
                  onClick={() => void handleToggleActive(d)}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {togglingId === d.doctorId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {d.isActive
                      ? lang === 'bn'
                        ? 'বন্ধ করুন'
                        : 'Deactivate'
                      : lang === 'bn'
                      ? 'চালু করুন'
                      : 'Activate'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(d)}
                  aria-label="Delete doctor"
                  className="min-h-[36px] px-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 inline-flex items-center gap-1 ml-auto"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {/* Optional Photo/PDF imported drafts ready to review & save */}
      {activeDrafts.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-amber-950">
                {lang === 'bn'
                  ? `ছবি / PDF থেকে আনা খসড়া (${activeDrafts.length} জন)`
                  : `Imported Drafts (${activeDrafts.length})`}
              </h3>
              <p className="text-[11px] text-amber-900 mt-0.5">
                {lang === 'bn'
                  ? 'প্রতিটি যাচাই করে "সেভ করুন" অথবা একবারে "সব সেভ করুন" ক্লিক করুন।'
                  : 'Review each entry with "Save", or click "Save All" to store them in Firestore.'}
              </p>
            </div>
            <button
              type="button"
              disabled={savingAllDrafts}
              onClick={() => void handleSaveAllDrafts()}
              className="min-h-[36px] px-3.5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              {savingAllDrafts && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{lang === 'bn' ? 'সব সেভ করুন' : 'Save All'}</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {activeDrafts.map((item, idx) => {
              const itemKey = item.draftId || `${item.importedAt}-${idx}`;
              return (
                <div
                  key={itemKey}
                  className="rounded-lg border border-amber-200 bg-white p-3 flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-[#0F2238] truncate">{item.name}</p>
                    {item.specialty && (
                      <p className="text-[11px] text-slate-600 truncate">{item.specialty}</p>
                    )}
                    {item.qualifications && (
                      <p className="text-[11px] text-slate-500 truncate">{item.qualifications}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openDraftInForm(item)}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-[11px] font-semibold"
                    >
                      {lang === 'bn' ? 'সেভ করুন' : 'Save'}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeDraftByKey(itemKey)}
                      aria-label="Remove draft"
                      className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Manual Add / Edit Doctor Modal */}
      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 overflow-y-auto">
          <form
            onSubmit={handleSave}
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-5 sm:p-6 my-auto space-y-4 max-h-[92vh] overflow-y-auto shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base sm:text-lg font-bold text-[#0F2238]">
                {isNew
                  ? lang === 'bn'
                    ? 'নতুন ডাক্তার যোগ করুন'
                    : 'Add New Doctor'
                  : lang === 'bn'
                  ? 'ডাক্তারের তথ্য সম্পাদনা'
                  : 'Edit Doctor'}
              </h3>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Doctor Name (English) *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={140}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Dr. Amitava Sen"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ডাক্তারের নাম (বাংলা — ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={form.nameBn}
                  onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                  placeholder="যেমন: ডাঃ অমিতাভ সেন"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Specialty / বিভাগ (English) *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={form.specialty}
                  onChange={(e) => setForm({ ...form, specialty: e.target.value })}
                  placeholder="e.g. General Medicine"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  বিভাগ (বাংলা — ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  maxLength={140}
                  value={form.specialtyBn}
                  onChange={(e) => setForm({ ...form, specialtyBn: e.target.value })}
                  placeholder="যেমন: মেডিসিন"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Qualifications / ডিগ্রি *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={240}
                  value={form.qualifications}
                  onChange={(e) => setForm({ ...form, qualifications: e.target.value })}
                  placeholder="e.g. MBBS, MD (Medicine)"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Chamber Days / Time (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={form.chamberSummary}
                  onChange={(e) => setForm({ ...form, chamberSummary: e.target.value })}
                  placeholder="e.g. Mon, Wed, Fri — 5:00 PM to 8:00 PM"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {lang === 'bn' ? 'ডাক্তারের ফি (₹ টাকা)' : 'Consultation Fee (₹ INR)'}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  step="1"
                  value={form.consultationFee}
                  onChange={(e) => setForm({ ...form, consultationFee: e.target.value })}
                  placeholder={lang === 'bn' ? 'যেমন: 500' : 'e.g. 500'}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
                />
              </div>
              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 min-h-[42px] text-xs font-semibold text-[#0F2238] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.showFeeToPatients}
                    onChange={(e) => setForm({ ...form, showFeeToPatients: e.target.checked })}
                    className="w-4 h-4 accent-[#0B3B66]"
                  />
                  <span>
                    {lang === 'bn'
                      ? 'বুকিংয়ে রোগীদের ফি দেখান'
                      : 'Show fee to patients during booking'}
                  </span>
                </label>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Attached Hospital (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={form.attachedHospital}
                  onChange={(e) => setForm({ ...form, attachedHospital: e.target.value })}
                  placeholder="e.g. SSKM Hospital"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Order
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={form.displayOrder}
                    onChange={(e) =>
                      setForm({ ...form, displayOrder: Number(e.target.value) || 0 })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
                  />
                </div>
                <div className="flex items-end">
                  <label className="inline-flex items-center gap-2 min-h-[42px] text-xs font-semibold text-[#0F2238]">
                    <input
                      type="checkbox"
                      checked={form.isActive}
                      onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                      className="w-4 h-4"
                    />
                    <span>{lang === 'bn' ? 'সক্রিয়' : 'Active'}</span>
                  </label>
                </div>
              </div>
            </div>

            {isNew && (
              <div className="rounded-xl border border-[#CFE0F2] bg-[#F4F8FC] p-4 space-y-3">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.createInitialSchedule}
                    onChange={(e) =>
                      setForm({ ...form, createInitialSchedule: e.target.checked })
                    }
                    className="w-4 h-4 mt-0.5 accent-[#0B3B66]"
                  />
                  <div>
                    <p className="text-xs sm:text-sm font-bold text-[#0B3B66]">
                      {lang === 'bn'
                        ? 'প্রাথমিক চেম্বার সময়সূচি (অনলাইন বুকিং চালু করতে)'
                        : 'Initial Chamber Schedule (for Online Booking)'}
                    </p>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      {lang === 'bn'
                        ? 'এটি চালু রাখলে ডাক্তার সেভ হওয়ার সাথে সাথেই রোগীরা অ্যাপয়েন্টমেন্ট বুক করতে পারবেন।'
                        : 'Creates an open weekly schedule right away so patients can book immediately.'}
                    </p>
                  </div>
                </label>

                {form.createInitialSchedule && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'সেশনের নাম *' : 'Session Name *'}
                        </label>
                        <input
                          type="text"
                          required
                          minLength={2}
                          maxLength={100}
                          value={form.sessionLabel}
                          onChange={(e) => setForm({ ...form, sessionLabel: e.target.value })}
                          placeholder="e.g. Evening Session"
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'প্রদর্শিত সময় *' : 'Display Time *'}
                        </label>
                        <input
                          type="text"
                          required
                          minLength={2}
                          maxLength={80}
                          value={form.displayTime}
                          onChange={(e) => setForm({ ...form, displayTime: e.target.value })}
                          placeholder="e.g. 5:00 PM"
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'শুরুর সময় (24h)' : 'Start Time (24h)'}
                        </label>
                        <input
                          type="time"
                          value={form.startTime}
                          onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'শেষের সময় (24h)' : 'End Time (24h)'}
                        </label>
                        <input
                          type="time"
                          value={form.endTime}
                          onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'সর্বোচ্চ রোগী (খালি = সীমা নেই)' : 'Max Limit (blank = no limit)'}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={1000}
                          value={form.maxCapacity}
                          onChange={(e) => setForm({ ...form, maxCapacity: e.target.value })}
                          placeholder={lang === 'bn' ? 'খালি রাখলে সীমা নেই' : 'Blank = unlimited'}
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          {lang === 'bn' ? 'সেশনের ধরন' : 'Session Type'}
                        </label>
                        <select
                          value={form.sessionType}
                          onChange={(e) =>
                            setForm({ ...form, sessionType: e.target.value as SessionType })
                          }
                          className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        >
                          <option value="morning">{lang === 'bn' ? 'সকাল (Morning)' : 'Morning'}</option>
                          <option value="afternoon">{lang === 'bn' ? 'দুপুর (Afternoon)' : 'Afternoon'}</option>
                          <option value="evening">{lang === 'bn' ? 'সন্ধ্যা (Evening)' : 'Evening'}</option>
                          <option value="general">{lang === 'bn' ? 'সাধারণ (General)' : 'General'}</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <span className="block text-[11px] font-semibold text-slate-700 mb-1.5">
                        {lang === 'bn' ? 'সাপ্তাহিক চেম্বার দিন (রবিবার বন্ধ) *' : 'Chamber Days (Mon–Sat) *'}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAY_CHOICES.map((w) => {
                          const active = form.weekdays.includes(w.val);
                          return (
                            <button
                              key={w.val}
                              type="button"
                              onClick={() =>
                                setForm((prev) => ({
                                  ...prev,
                                  weekdays: active
                                    ? prev.weekdays.filter((x) => x !== w.val)
                                    : [...prev.weekdays, w.val].sort((a, b) => a - b),
                                }))
                              }
                              className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold border transition-colors ${
                                active
                                  ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {lang === 'bn' ? w.bn : w.en}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {formError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {formError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
              >
                {lang === 'bn' ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] px-5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-70"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'bn' ? 'সেভ করুন' : 'Save Doctor'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Doctor Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-red-200 p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-red-900">
              {lang === 'bn' ? 'ডাক্তার মুছে ফেলবেন?' : 'Delete Doctor?'}
            </h3>
            <p className="text-xs text-slate-700">
              <strong>{deleteTarget.name}</strong> ({deleteTarget.specialty}) — {clinic.name}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
              >
                {lang === 'bn' ? 'ফিরে যান' : 'Keep'}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="min-h-[40px] px-4 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 inline-flex items-center gap-1.5 disabled:opacity-70"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'bn' ? 'মুছে ফেলুন' : 'Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {photoModalOpen && (
        <DoctorPhotoImportModal
          clinic={clinic}
          existingDoctors={doctors}
          lang={lang}
          onClose={() => setPhotoModalOpen(false)}
          onConfirmDrafts={handleConfirmPhotoDrafts}
        />
      )}
    </div>
  );
}

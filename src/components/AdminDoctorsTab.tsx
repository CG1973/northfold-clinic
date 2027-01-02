import { useState, type FormEvent } from 'react';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { AlertCircle, Camera, CheckCircle2, Loader2, Plus, Power, Pencil, Trash2, X } from 'lucide-react';
import { writeAuditLog } from '../lib/bookingService';
import { getLegacyRootClinic } from '../lib/clinicConfig';
import { resolveClinicCollectionPaths } from '../lib/clinicCollectionPaths';
import { generateSafeId } from '../lib/crypto';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type { DoctorPhotoImportDraft } from '../lib/saasServiceInterfaces';
import type { Clinic, Doctor, Language } from '../types';
import { DoctorPhotoImportModal } from './DoctorPhotoImportModal';

interface Props {
  clinic?: Clinic;
  doctors: Doctor[];
  lang: Language;
  adminUid: string;
  adminEmail: string | null | undefined;
  onRefresh: () => Promise<void>;
}

const EMPTY_FORM = {
  doctorId: '',
  name: '',
  nameBn: '',
  specialty: '',
  specialtyBn: '',
  qualifications: '',
  professionalDetails: '',
  professionalDetailsBn: '',
  attachedHospital: '',
  attachedHospitalBn: '',
  chamberSummary: '',
  chamberSummaryBn: '',
  displayOrder: 10,
  isActive: true,
  consultationFee: '',
  showFeeToPatients: false,
};

export function AdminDoctorsTab({ clinic, doctors, lang, adminUid, adminEmail, onRefresh }: Props) {
  const activeClinic = clinic ?? getLegacyRootClinic();
  const paths = resolveClinicCollectionPaths(activeClinic);
  const [editing, setEditing] = useState(false);
  const [photoImportOpen, setPhotoImportOpen] = useState(false);
  const [photoDrafts, setPhotoDrafts] = useState<DoctorPhotoImportDraft[]>([]);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const clinicScopedDrafts = photoDrafts.filter(
    (d) => d.clinicId === activeClinic.clinicId
  );

  function handleConfirmPhotoDrafts(drafts: DoctorPhotoImportDraft[]) {
    const scoped = drafts.filter((d) => d.clinicId === activeClinic.clinicId);
    if (!scoped.length) return;
    setPhotoDrafts((prev) => [...scoped, ...prev]);
    setBanner({
      type: 'success',
      message:
        lang === 'bn'
          ? `${scoped.length} জন ডাক্তার ফেজ ১ সেশন প্রিভিউতে যোগ হয়েছে (Firestore-এ সেভ হয়নি; স্থায়ী সেভিংয়ের জন্য ফেজ ২ প্রয়োজন)।`
          : `Added ${scoped.length} doctor(s) to ${activeClinic.name} Phase 1 preview only (not saved to Firestore — Phase 2 backend integration required for persistence).`,
    });
  }

  function openNew() {
    setForm({ ...EMPTY_FORM, displayOrder: doctors.length + 1 });
    setIsNew(true);
    setError(null);
    setEditing(true);
  }

  function openEdit(d: Doctor) {
    setForm({
      doctorId: d.doctorId,
      name: d.name,
      nameBn: d.nameBn,
      specialty: d.specialty,
      specialtyBn: d.specialtyBn,
      qualifications: d.qualifications,
      professionalDetails: d.professionalDetails || '',
      professionalDetailsBn: d.professionalDetailsBn || '',
      attachedHospital: d.attachedHospital || '',
      attachedHospitalBn: d.attachedHospitalBn || '',
      chamberSummary: d.chamberSummary || '',
      chamberSummaryBn: d.chamberSummaryBn || '',
      displayOrder: d.displayOrder,
      isActive: d.isActive,
      consultationFee:
        typeof d.consultationFee === 'number' && d.consultationFee > 0
          ? String(d.consultationFee)
          : '',
      showFeeToPatients: Boolean(d.showFeeToPatients),
    });
    setIsNew(false);
    setError(null);
    setEditing(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const doctorId = isNew
        ? (form.doctorId.trim() || generateSafeId('doc')).replace(/[^a-zA-Z0-9_-]/g, '-')
        : form.doctorId;

      const parsedFee =
        form.consultationFee.trim() === ''
          ? 0
          : Math.max(0, Math.min(100000, Number(form.consultationFee.trim()) || 0));

      const payload: Record<string, unknown> = {
        ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
        doctorId,
        name: form.name.trim().slice(0, 140),
        nameBn: (form.nameBn.trim() || form.name.trim()).slice(0, 160),
        specialty: form.specialty.trim().slice(0, 120),
        specialtyBn: (form.specialtyBn.trim() || form.specialty.trim()).slice(0, 140),
        qualifications: form.qualifications.trim().slice(0, 240),
        professionalDetails: form.professionalDetails.trim().slice(0, 360),
        professionalDetailsBn: form.professionalDetailsBn.trim().slice(0, 400),
        attachedHospital: form.attachedHospital.trim().slice(0, 200),
        attachedHospitalBn: form.attachedHospitalBn.trim().slice(0, 240),
        chamberSummary: form.chamberSummary.trim().slice(0, 240),
        chamberSummaryBn: form.chamberSummaryBn.trim().slice(0, 280),
        displayOrder: Math.max(0, Math.min(999, Number(form.displayOrder) || 0)),
        isActive: form.isActive,
        consultationFee: parsedFee,
        showFeeToPatients: form.showFeeToPatients,
      };

      const ref = doc(db, paths.doctors, doctorId);
      const existingSnap = await getDoc(ref);
      if (!existingSnap.exists()) {
        await setDoc(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          ...payload,
          updatedAt: serverTimestamp(),
        });
      }

      await writeAuditLog(
        adminUid,
        adminEmail,
        isNew ? 'ADD_DOCTOR' : 'EDIT_DOCTOR',
        'doctor',
        doctorId,
        `${isNew ? 'Added' : 'Updated'} doctor ${String(payload.name)} (${String(payload.specialty)}), fee=INR ${parsedFee}, showFee=${form.showFeeToPatients}.`,
        activeClinic
      );
      await onRefresh();
      setEditing(false);
      setBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${String(payload.name)} — তথ্য Firestore-এ সংরক্ষিত হয়েছে।`
            : `Saved ${String(payload.name)} to Firestore.`,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, paths.doctors);
      } catch (formatted) {
        setError(formatted instanceof Error ? formatted.message : 'Save failed.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function toggleDoctorActive(d: Doctor) {
    setTogglingId(d.doctorId);
    setBanner(null);
    const nextActive = !d.isActive;
    try {
      const ref = doc(db, paths.doctors, d.doctorId);
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, {
          ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
          doctorId: d.doctorId,
          name: d.name.trim().slice(0, 140),
          nameBn: (d.nameBn.trim() || d.name.trim()).slice(0, 160),
          specialty: d.specialty.trim().slice(0, 120),
          specialtyBn: (d.specialtyBn.trim() || d.specialty.trim()).slice(0, 140),
          qualifications: d.qualifications.trim().slice(0, 240),
          professionalDetails: (d.professionalDetails || '').trim().slice(0, 360),
          professionalDetailsBn: (d.professionalDetailsBn || '').trim().slice(0, 400),
          attachedHospital: (d.attachedHospital || '').trim().slice(0, 200),
          attachedHospitalBn: (d.attachedHospitalBn || '').trim().slice(0, 240),
          chamberSummary: (d.chamberSummary || '').trim().slice(0, 240),
          chamberSummaryBn: (d.chamberSummaryBn || '').trim().slice(0, 280),
          displayOrder: Math.max(0, Math.min(999, Number(d.displayOrder) || 0)),
          isActive: nextActive,
          ...(typeof d.consultationFee === 'number' ? { consultationFee: d.consultationFee } : {}),
          ...(typeof d.showFeeToPatients === 'boolean' ? { showFeeToPatients: d.showFeeToPatients } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          isActive: nextActive,
          updatedAt: serverTimestamp(),
        });
      }
      await writeAuditLog(
        adminUid,
        adminEmail,
        'TOGGLE_DOCTOR_STATUS',
        'doctor',
        d.doctorId,
        `Set ${d.name} to ${nextActive ? 'active' : 'inactive'}.`,
        activeClinic
      );
      await onRefresh();
      setBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `${d.name} — এখন ${nextActive ? 'বুকিং চালু (সক্রিয়)' : 'বুকিং বন্ধ (নিষ্ক্রিয়)'}।`
            : `${d.name} is now ${nextActive ? 'Active (booking enabled)' : 'Inactive (booking disabled)'}.`,
      });
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Failed to update doctor status.';
      try {
        handleFirestoreError(err, OperationType.UPDATE, `${paths.doctors}/${d.doctorId}`);
      } catch (formatted) {
        if (formatted instanceof Error) msg = formatted.message;
      }
      setBanner({ type: 'error', message: msg });
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[#0F2238]">
            {lang === 'bn' ? 'ডাক্তার পরিচালনা' : 'Doctor Management'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {lang === 'bn'
              ? 'সব ডাক্তারের তথ্য সরাসরি Firestore-এ সংরক্ষিত।'
              : 'All doctor profiles are stored and served live from Firestore.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPhotoImportOpen(true)}
            className="min-h-[42px] px-4 py-2 rounded-lg border border-[#0B3B66] bg-white text-[#0B3B66] text-sm font-semibold hover:bg-sky-50 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            <span>{lang === 'bn' ? 'ছবি / PDF থেকে ডাক্তার' : 'Bulk Import (Photo / PDF)'}</span>
          </button>
          <button
            type="button"
            onClick={openNew}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'bn' ? 'নতুন ডাক্তার' : 'Add Doctor'}</span>
          </button>
        </div>
      </div>

      {clinicScopedDrafts.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-amber-950">
                {lang === 'bn'
                  ? 'ছবি থেকে আমদানিকৃত খসড়া (ফেজ ১ প্রিভিউ)'
                  : 'Pending Photo Import Preview'}
              </h3>
              <p className="text-xs text-amber-900 mt-0.5">
                {lang === 'bn'
                  ? 'এগুলো কেবল মেমোরি প্রিভিউতে আছে — Firestore-এ সংরক্ষিত নয় (ফেজ ২ ব্যাকএন্ড প্রয়োজন)।'
                  : 'Not saved to Firestore — persistent saving requires Phase 2 backend integration.'}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {clinicScopedDrafts.map((item, idx) => {
              const itemKey = item.draftId || `${item.importedAt}-${idx}`;
              return (
                <div
                  key={itemKey}
                  className="bg-white border border-amber-200 rounded-lg p-3.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-bold text-[#0F2238] truncate">{item.name}</p>
                    {item.specialty && (
                      <p className="text-xs font-semibold text-[#0E4D85]">{item.specialty}</p>
                    )}
                    {item.qualifications && (
                      <p className="text-xs text-slate-700">{item.qualifications}</p>
                    )}
                    {(item.visitingHours || item.chamberTimings.length > 0) && (
                      <p className="text-xs text-slate-600">
                        {item.visitingHours || item.chamberTimings.join(' · ')}
                      </p>
                    )}
                    {(item.consultationFee || item.maxCapacity) && (
                      <p className="text-xs text-slate-600 tabular-nums">
                        {[
                          item.consultationFee ? `Fee: ${item.consultationFee}` : '',
                          item.maxCapacity ? `Max Cap: ${item.maxCapacity}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                    {item.sourcePage && (
                      <p className="text-[11px] text-slate-500">
                        {item.sourceFileName} · p.{item.sourcePage}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setPhotoDrafts((prev) =>
                        prev.filter((d) => (d.draftId || d.importedAt) !== (item.draftId || item.importedAt))
                      )
                    }
                    aria-label="Remove preview draft"
                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-red-700 hover:bg-red-50 shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {banner && (
        <div
          className={`rounded-xl border p-3.5 text-xs sm:text-sm flex items-start gap-2.5 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#15803D]" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
          )}
          <span className="font-medium leading-relaxed">{banner.message}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[...doctors]
          .sort((a, b) => a.displayOrder - b.displayOrder)
          .map((d) => (
            <div
              key={d.doctorId}
              className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-[#0E4D85]">
                      {d.specialty} · #{d.displayOrder}
                    </p>
                    <h3 className="text-base font-bold text-[#0F2238] mt-0.5">{d.name}</h3>
                    <p className="text-xs text-slate-600">{d.nameBn}</p>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      d.isActive ? 'text-[#15803D]' : 'text-slate-500'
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
                {d.attachedHospital && (
                  <p className="text-xs text-slate-500 mt-1">{d.attachedHospital}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  {typeof d.consultationFee === 'number' && d.consultationFee > 0 ? (
                    <span className="font-semibold text-[#0B3B66] bg-[#F0F6FC] border border-[#CFE0F2] px-2 py-0.5 rounded tabular-nums">
                      {lang === 'bn' ? `ফি: ₹${d.consultationFee}` : `Fee: ₹${d.consultationFee}`}
                    </span>
                  ) : (
                    <span className="text-slate-500">
                      {lang === 'bn' ? 'ফি সেট করা হয়নি' : 'Fee not set'}
                    </span>
                  )}
                  {typeof d.consultationFee === 'number' && d.consultationFee > 0 && (
                    <span
                      className={`text-[11px] font-medium ${
                        d.showFeeToPatients ? 'text-[#15803D]' : 'text-amber-700'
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
              </div>

              <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => openEdit(d)}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>{lang === 'bn' ? 'সম্পাদনা' : 'Edit'}</span>
                </button>
                <button
                  type="button"
                  disabled={togglingId === d.doctorId}
                  onClick={() => toggleDoctorActive(d)}
                  className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {togglingId === d.doctorId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {d.isActive
                      ? lang === 'bn'
                        ? 'নিষ্ক্রিয় করুন'
                        : 'Deactivate'
                      : lang === 'bn'
                      ? 'সক্রিয় করুন'
                      : 'Activate'}
                  </span>
                </button>
              </div>
            </div>
          ))}
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 overflow-y-auto">
          <form
            onSubmit={handleSave}
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-5 sm:p-6 my-auto space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-lg font-bold text-[#0F2238]">
                {isNew
                  ? lang === 'bn'
                    ? 'নতুন ডাক্তার যোগ করুন'
                    : 'Add New Doctor'
                  : lang === 'bn'
                  ? 'ডাক্তারের তথ্য সম্পাদনা'
                  : 'Edit Doctor Profile'}
              </h3>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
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
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ডাক্তারের নাম (বাংলা) *
                </label>
                <input
                  type="text"
                  required
                  value={form.nameBn}
                  onChange={(e) => setForm({ ...form, nameBn: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Specialty (English) *
                </label>
                <input
                  type="text"
                  required
                  value={form.specialty}
                  onChange={(e) => setForm({ ...form, specialty: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  বিভাগ (বাংলা) *
                </label>
                <input
                  type="text"
                  required
                  value={form.specialtyBn}
                  onChange={(e) => setForm({ ...form, specialtyBn: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Qualifications *
                </label>
                <input
                  type="text"
                  required
                  value={form.qualifications}
                  onChange={(e) => setForm({ ...form, qualifications: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Attached Hospital (English)
                </label>
                <input
                  type="text"
                  value={form.attachedHospital}
                  onChange={(e) => setForm({ ...form, attachedHospital: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  হাসপাতাল (বাংলা)
                </label>
                <input
                  type="text"
                  value={form.attachedHospitalBn}
                  onChange={(e) => setForm({ ...form, attachedHospitalBn: e.target.value })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Professional Details
                </label>
                <input
                  type="text"
                  value={form.professionalDetails}
                  onChange={(e) => setForm({ ...form, professionalDetails: e.target.value })}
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
                  Display Order
                </label>
                <input
                  type="number"
                  min={0}
                  max={999}
                  value={form.displayOrder}
                  onChange={(e) => setForm({ ...form, displayOrder: Number(e.target.value) })}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
                />
              </div>
              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 min-h-[42px] text-sm font-medium text-[#0F2238]">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                    className="w-4 h-4"
                  />
                  <span>{lang === 'bn' ? 'সক্রিয় ডাক্তার' : 'Active for booking'}</span>
                </label>
              </div>
            </div>

            {error && <p className="text-xs text-red-700">{error}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-medium"
              >
                {lang === 'bn' ? 'বাতিল' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-2"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{lang === 'bn' ? 'সংরক্ষণ করুন' : 'Save Doctor'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
      {photoImportOpen && (
        <DoctorPhotoImportModal
          clinic={activeClinic}
          existingDoctors={doctors}
          lang={lang}
          onClose={() => setPhotoImportOpen(false)}
          onConfirmDrafts={handleConfirmPhotoDrafts}
        />
      )}
    </div>
  );
}

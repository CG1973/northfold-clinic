import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  Plus,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  assignClinicOwnerAccount,
  bootstrapInitialClinic,
  createClinicRecord,
  extractRuleSafeErrorMessage,
  listClinicsFromFirestore,
  listRecentPlatformAuditLogs,
  suggestBookingPrefix,
  suggestClinicSlug,
  updateClinicGovernanceAndBilling,
  type MasterActor,
} from '../lib/masterClinicService';
import type {
  AuditLog,
  Clinic,
  ClinicStatus,
  Language,
  ManagementBillingCycle,
  ManagementMode,
  ManagementPaymentStatus,
} from '../types';

interface Props {
  actor: MasterActor;
  lang: Language;
  onOpenClinicAdmin?: (slug: string) => void;
}

type ActivePanel =
  | { kind: 'none' }
  | { kind: 'create' }
  | { kind: 'manage'; clinic: Clinic }
  | { kind: 'owner'; clinic: Clinic };

const STATUS_BADGE: Record<ClinicStatus, string> = {
  active: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  setup_pending: 'bg-amber-50 text-amber-800 border-amber-200',
  suspended: 'bg-red-50 text-red-800 border-red-200',
  archived: 'bg-slate-100 text-slate-600 border-slate-200',
};

const PAYMENT_BADGE: Record<ManagementPaymentStatus, string> = {
  paid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  overdue: 'bg-red-50 text-red-800 border-red-200',
  waived: 'bg-slate-100 text-slate-700 border-slate-200',
  not_applicable: 'bg-slate-50 text-slate-600 border-slate-200',
};

export function MasterClinicManager({ actor, lang, onOpenClinicAdmin }: Props) {
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [panel, setPanel] = useState<ActivePanel>({ kind: 'none' });
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Create form state
  const [newName, setNewName] = useState('');
  const [newNameBn, setNewNameBn] = useState('');
  const [newClinicId, setNewClinicId] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [newPrefix, setNewPrefix] = useState('');
  const [prefixTouched, setPrefixTouched] = useState(false);
  const [newStatus, setNewStatus] = useState<ClinicStatus>('setup_pending');
  const [newPhone, setNewPhone] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newOwnerUid, setNewOwnerUid] = useState('');
  const [newOwnerEmail, setNewOwnerEmail] = useState('');
  const [newMode, setNewMode] = useState<ManagementMode>('SELF_MANAGED');
  const [newCharge, setNewCharge] = useState('0');
  const [newCycle, setNewCycle] = useState<ManagementBillingCycle>('none');
  const [newPaymentStatus, setNewPaymentStatus] =
    useState<ManagementPaymentStatus>('not_applicable');
  const [newBillingNote, setNewBillingNote] = useState('');

  // Manage / billing form state
  const [editName, setEditName] = useState('');
  const [editNameBn, setEditNameBn] = useState('');
  const [editStatus, setEditStatus] = useState<ClinicStatus>('active');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editPrefix, setEditPrefix] = useState('');
  const [editCharge, setEditCharge] = useState('0');
  const [editCycle, setEditCycle] = useState<ManagementBillingCycle>('none');
  const [editPaymentStatus, setEditPaymentStatus] =
    useState<ManagementPaymentStatus>('not_applicable');
  const [editBillingNote, setEditBillingNote] = useState('');

  // Assign owner form state
  const [assignUid, setAssignUid] = useState('');
  const [assignEmail, setAssignEmail] = useState('');
  const [assignDisplayName, setAssignDisplayName] = useState('');

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [clinicRows, auditRows] = await Promise.all([
        listClinicsFromFirestore(),
        listRecentPlatformAuditLogs(10).catch(() => [] as AuditLog[]),
      ]);
      setClinics(clinicRows);
      setLogs(auditRows);
    } catch (err) {
      setLoadError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  function openCreatePanel() {
    setActionError(null);
    setActionSuccess(null);
    setNewName('');
    setNewNameBn('');
    setNewClinicId('');
    setSlugTouched(false);
    setNewPrefix('');
    setPrefixTouched(false);
    setNewStatus('setup_pending');
    setNewPhone('');
    setNewAddress('');
    setNewOwnerUid('');
    setNewOwnerEmail('');
    setNewMode('SELF_MANAGED');
    setNewCharge('0');
    setNewCycle('none');
    setNewPaymentStatus('not_applicable');
    setNewBillingNote('');
    setPanel({ kind: 'create' });
  }

  function openManagePanel(clinic: Clinic) {
    setActionError(null);
    setActionSuccess(null);
    const svc = clinic.managementService;
    setEditName(clinic.name || '');
    setEditNameBn(clinic.nameBn || '');
    setEditStatus(clinic.status);
    setEditPhone(clinic.phone || '');
    setEditAddress(clinic.address || '');
    setEditPrefix(clinic.bookingPrefix || '');
    setEditCharge(String(svc?.serviceChargeAmount ?? 0));
    setEditCycle(svc?.billingCycle ?? 'none');
    setEditPaymentStatus(svc?.paymentStatus ?? 'not_applicable');
    setEditBillingNote(svc?.billingNote || '');
    setPanel({ kind: 'manage', clinic });
  }

  function openOwnerPanel(clinic: Clinic) {
    setActionError(null);
    setActionSuccess(null);
    setAssignUid(clinic.ownerUid || '');
    setAssignEmail(clinic.ownerEmail || '');
    setAssignDisplayName('');
    setPanel({ kind: 'owner', clinic });
  }

  function handleNameChange(val: string) {
    setNewName(val);
    if (!slugTouched) setNewClinicId(suggestClinicSlug(val));
    if (!prefixTouched) setNewPrefix(suggestBookingPrefix(val));
  }

  function handleModeChange(nextMode: ManagementMode) {
    setNewMode(nextMode);
    if (nextMode === 'SELF_MANAGED') {
      setNewCharge('0');
      setNewCycle('none');
      setNewPaymentStatus('not_applicable');
    } else {
      setNewCycle('monthly');
      setNewPaymentStatus('pending');
    }
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);
    setSubmitting(true);
    try {
      const { clinicId } = await createClinicRecord(
        {
          clinicId: newClinicId,
          name: newName,
          nameBn: newNameBn,
          bookingPrefix: newPrefix,
          status: newStatus,
          phone: newPhone,
          address: newAddress,
          ownerUid: newOwnerUid,
          ownerEmail: newOwnerEmail,
          managementMode: newMode,
          serviceChargeAmount: Number(newCharge) || 0,
          billingCycle: newCycle,
          paymentStatus: newPaymentStatus,
          billingNote: newBillingNote,
        },
        actor
      );
      setActionSuccess(
        `Clinic "${clinicId}" created with ownerAuthorized=false and logged in platform_audit_logs.`
      );
      setPanel({ kind: 'none' });
      await refreshAll();
    } catch (err) {
      setActionError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleManageSubmit(e: FormEvent) {
    e.preventDefault();
    if (panel.kind !== 'manage') return;
    setActionError(null);
    setActionSuccess(null);
    setSubmitting(true);
    try {
      await updateClinicGovernanceAndBilling(
        panel.clinic,
        {
          name: editName,
          nameBn: editNameBn,
          status: editStatus,
          phone: editPhone,
          address: editAddress,
          bookingPrefix: editPrefix,
          serviceChargeAmount: Number(editCharge) || 0,
          billingCycle: editCycle,
          paymentStatus: editPaymentStatus,
          billingNote: editBillingNote,
        },
        actor
      );
      setActionSuccess(`Saved governance & billing updates for "${panel.clinic.clinicId}".`);
      setPanel({ kind: 'none' });
      await refreshAll();
    } catch (err) {
      setActionError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAssignOwnerSubmit(e: FormEvent) {
    e.preventDefault();
    if (panel.kind !== 'owner') return;
    setActionError(null);
    setActionSuccess(null);
    setSubmitting(true);
    try {
      await assignClinicOwnerAccount(
        panel.clinic,
        assignUid,
        assignEmail,
        assignDisplayName,
        actor
      );
      setActionSuccess(
        `Assigned owner ${assignEmail.trim().toLowerCase()} to "${panel.clinic.clinicId}".`
      );
      setPanel({ kind: 'none' });
      await refreshAll();
    } catch (err) {
      setActionError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickAssignSelf(clinic: Clinic) {
    if (!actor.uid || !actor.email) {
      openOwnerPanel(clinic);
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    setSubmitting(true);
    try {
      await assignClinicOwnerAccount(
        clinic,
        actor.uid,
        actor.email,
        'Master Admin',
        actor
      );
      setActionSuccess(
        `Assigned ${actor.email} as Owner/Admin for "${clinic.clinicId}". You can now manage doctors, schedules, fees, and walk-in bookings in its Admin Portal.`
      );
      await refreshAll();
    } catch (err) {
      setActionError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBootstrapClinic(kind: 'suraksha' | 'suniti') {
    setActionError(null);
    setActionSuccess(null);
    setSubmitting(true);
    try {
      const res = await bootstrapInitialClinic(kind, actor);
      setActionSuccess(
        res.alreadyExisted
          ? `Clinic "${res.clinicId}" is already registered.`
          : `Registered "${res.clinicId}" in Firestore (existing bookings untouched). You can now click "Owner" to assign its owner account.`
      );
      await refreshAll();
    } catch (err) {
      setActionError(extractRuleSafeErrorMessage(err).message);
    } finally {
      setSubmitting(false);
    }
  }

  const hasSurakshaDoc = clinics.some((c) => c.clinicId === 'suraksha');
  const hasSunitiDoc = clinics.some((c) => c.clinicId === 'suniti');
  const activeCount = clinics.filter((c) => c.status === 'active').length;
  const suspendedCount = clinics.filter((c) => c.status === 'suspended').length;
  const authorizedCount = clinics.filter(
    (c) =>
      c.managementService?.mode === 'NORTHFOLD_MANAGED' &&
      c.managementService?.ownerAuthorized === true
  ).length;

  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <p className="text-[11px] font-semibold text-slate-500">Total Clinics</p>
          <p className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{clinics.length}</p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
          <p className="text-[11px] font-semibold text-emerald-700">Active</p>
          <p className="text-xl font-bold text-emerald-900 mt-0.5 tabular-nums">{activeCount}</p>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50/60 px-4 py-3">
          <p className="text-[11px] font-semibold text-red-700">Suspended</p>
          <p className="text-xl font-bold text-red-900 mt-0.5 tabular-nums">{suspendedCount}</p>
        </div>
        <div className="rounded-xl border border-sky-200 bg-sky-50/60 px-4 py-3">
          <p className="text-[11px] font-semibold text-sky-700">Northfold Authorized</p>
          <p className="text-xl font-bold text-sky-900 mt-0.5 tabular-nums">{authorizedCount}</p>
        </div>
      </div>

      {/* Action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
          <Building2 className="w-4 h-4 text-slate-600" />
          <span>{lang === 'bn' ? 'ক্লিনিক ম্যানেজমেন্ট' : 'Registered Clinics'}</span>
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{lang === 'bn' ? 'রিফ্রেশ' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={openCreatePanel}
            className="min-h-[38px] px-4 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>{lang === 'bn' ? 'নতুন ক্লিনিক যোগ করুন' : 'Add New Clinic'}</span>
          </button>
        </div>
      </div>

      {actionSuccess && (
        <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 text-xs flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{actionSuccess}</span>
        </div>
      )}
      {actionError && (
        <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-red-900 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{actionError}</span>
        </div>
      )}
      {loadError && (
        <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-950 text-xs flex items-start gap-2 leading-relaxed">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <span>{loadError}</span>
        </div>
      )}

      {!loading && (!hasSurakshaDoc || !hasSunitiDoc) && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-sky-950 max-w-xl">
            <p className="font-bold">Quick Setup: Register Initial Clinics</p>
            <p className="mt-0.5 text-sky-900">
              One-click creates <code className="font-mono">/clinics/suraksha</code> and{' '}
              <code className="font-mono">/clinics/suniti</code> with{' '}
              <code className="font-mono">ownerAuthorized: false</code>. Existing Suraksha bookings
              and doctors are never modified.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!hasSurakshaDoc && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleBootstrapClinic('suraksha')}
                className="min-h-[36px] px-3.5 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-60"
              >
                Register Surokkha Clinic
              </button>
            )}
            {!hasSunitiDoc && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleBootstrapClinic('suniti')}
                className="min-h-[36px] px-3.5 rounded-lg border border-sky-400 bg-white text-sky-950 text-xs font-semibold hover:bg-sky-50 disabled:opacity-60"
              >
                Register Suniti Polyclinic
              </button>
            )}
          </div>
        </div>
      )}

      {/* Create Clinic Panel */}
      {panel.kind === 'create' && (
        <form
          onSubmit={handleCreateSubmit}
          className="rounded-xl border border-slate-300 bg-slate-50 p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {lang === 'bn' ? 'নতুন ক্লিনিক তৈরি করুন' : 'Create New Clinic'}
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                New clinics start with <code className="font-mono">ownerAuthorized: false</code>.
                Only the assigned clinic owner can grant operational access.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="p-1.5 rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic Name (English) *</label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={160}
                value={newName}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="e.g. Seva Polyclinic"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic Name (Bengali)</label>
              <input
                type="text"
                maxLength={180}
                value={newNameBn}
                onChange={(e) => setNewNameBn(e.target.value)}
                placeholder="Optional"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic ID / URL Slug *</label>
              <input
                type="text"
                required
                pattern="[a-z0-9][a-z0-9-]{0,47}"
                value={newClinicId}
                onChange={(e) => {
                  setSlugTouched(true);
                  setNewClinicId(e.target.value.toLowerCase());
                }}
                placeholder="seva-polyclinic"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white font-mono focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <p className="text-[11px] text-slate-500 mt-1 font-mono">
                Portal: /c/{newClinicId || 'clinic-slug'}/admin
              </p>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Booking Prefix (2–6 A-Z/0-9) *</label>
              <input
                type="text"
                required
                pattern="[A-Z0-9]{2,6}"
                maxLength={6}
                value={newPrefix}
                onChange={(e) => {
                  setPrefixTouched(true);
                  setNewPrefix(e.target.value.toUpperCase());
                }}
                placeholder="SEV"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white font-mono uppercase focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Initial Status *</label>
              <select
                value={newStatus}
                onChange={(e) => setNewStatus(e.target.value as ClinicStatus)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="setup_pending">setup_pending</option>
                <option value="active">active</option>
                <option value="suspended">suspended</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Contact Phone</label>
              <input
                type="text"
                maxLength={30}
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="Optional"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">Address</label>
              <input
                type="text"
                maxLength={240}
                value={newAddress}
                onChange={(e) => setNewAddress(e.target.value)}
                placeholder="Optional"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Owner Firebase UID (optional)</label>
              <input
                type="text"
                maxLength={128}
                value={newOwnerUid}
                onChange={(e) => setNewOwnerUid(e.target.value)}
                placeholder="Can assign later"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white font-mono focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Owner Email (optional)</label>
              <input
                type="email"
                maxLength={180}
                value={newOwnerEmail}
                onChange={(e) => setNewOwnerEmail(e.target.value)}
                placeholder="owner@clinic.com"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Management Mode</label>
              <select
                value={newMode}
                onChange={(e) => handleModeChange(e.target.value as ManagementMode)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="SELF_MANAGED">SELF_MANAGED (Free)</option>
                <option value="NORTHFOLD_MANAGED">NORTHFOLD_MANAGED</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Charge (INR)</label>
              <input
                type="number"
                min={0}
                max={1000000}
                disabled={newMode === 'SELF_MANAGED'}
                value={newCharge}
                onChange={(e) => setNewCharge(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Billing Cycle</label>
              <select
                disabled={newMode === 'SELF_MANAGED'}
                value={newCycle}
                onChange={(e) => setNewCycle(e.target.value as ManagementBillingCycle)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                <option value="none">none</option>
                <option value="monthly">monthly</option>
                <option value="quarterly">quarterly</option>
                <option value="annual">annual</option>
                <option value="one_time">one_time</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Payment Status</label>
              <select
                value={newPaymentStatus}
                onChange={(e) => setNewPaymentStatus(e.target.value as ManagementPaymentStatus)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
              >
                {newMode === 'SELF_MANAGED' ? (
                  <>
                    <option value="not_applicable">not_applicable</option>
                    <option value="waived">waived</option>
                  </>
                ) : (
                  <>
                    <option value="pending">pending</option>
                    <option value="paid">paid</option>
                    <option value="overdue">overdue</option>
                    <option value="waived">waived</option>
                    <option value="not_applicable">not_applicable</option>
                  </>
                )}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-5 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-2 disabled:opacity-70"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Create Clinic</span>
            </button>
          </div>
        </form>
      )}

      {/* Manage / Billing Panel */}
      {panel.kind === 'manage' && (
        <form
          onSubmit={handleManageSubmit}
          className="rounded-xl border border-slate-300 bg-slate-50 p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Manage &amp; Billing: {panel.clinic.name} ({panel.clinic.clinicId})
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Mode: <strong className="font-mono">{panel.clinic.managementService?.mode || 'SELF_MANAGED'}</strong> ·{' '}
                Owner Authorized:{' '}
                <strong className="font-mono">
                  {panel.clinic.managementService?.ownerAuthorized ? 'true' : 'false'}
                </strong>{' '}
                (Master Admin cannot flip authorization flags.)
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="p-1.5 rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic Name (English)</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Status</label>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as ClinicStatus)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              >
                <option value="active">active</option>
                <option value="setup_pending">setup_pending</option>
                <option value="suspended">suspended</option>
                <option value="archived">archived</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Phone</label>
              <input
                type="text"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Booking Prefix</label>
              <input
                type="text"
                pattern="[A-Z0-9]{2,6}"
                maxLength={6}
                value={editPrefix}
                onChange={(e) => setEditPrefix(e.target.value.toUpperCase())}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white font-mono uppercase"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Service Charge (INR)</label>
              <input
                type="number"
                min={0}
                max={1000000}
                disabled={(panel.clinic.managementService?.mode || 'SELF_MANAGED') === 'SELF_MANAGED'}
                value={editCharge}
                onChange={(e) => setEditCharge(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Billing Cycle</label>
              <select
                disabled={(panel.clinic.managementService?.mode || 'SELF_MANAGED') === 'SELF_MANAGED'}
                value={editCycle}
                onChange={(e) => setEditCycle(e.target.value as ManagementBillingCycle)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100"
              >
                <option value="none">none</option>
                <option value="monthly">monthly</option>
                <option value="quarterly">quarterly</option>
                <option value="annual">annual</option>
                <option value="one_time">one_time</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Payment Status</label>
              <select
                value={editPaymentStatus}
                onChange={(e) => setEditPaymentStatus(e.target.value as ManagementPaymentStatus)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              >
                {(panel.clinic.managementService?.mode || 'SELF_MANAGED') === 'SELF_MANAGED' ? (
                  <>
                    <option value="not_applicable">not_applicable</option>
                    <option value="waived">waived</option>
                  </>
                ) : (
                  <>
                    <option value="pending">pending</option>
                    <option value="paid">paid</option>
                    <option value="overdue">overdue</option>
                    <option value="waived">waived</option>
                    <option value="not_applicable">not_applicable</option>
                  </>
                )}
              </select>
            </div>
            <div className="sm:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">Billing Note (optional)</label>
              <input
                type="text"
                maxLength={300}
                value={editBillingNote}
                onChange={(e) => setEditBillingNote(e.target.value)}
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-5 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-2 disabled:opacity-70"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Save Changes</span>
            </button>
          </div>
        </form>
      )}

      {/* Assign Owner Panel */}
      {panel.kind === 'owner' && (
        <form
          onSubmit={handleAssignOwnerSubmit}
          className="rounded-xl border border-slate-300 bg-slate-50 p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Assign Clinic Owner: {panel.clinic.name}
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Binds <code className="font-mono">ownerUid</code> on{' '}
                <code className="font-mono">/clinics/{panel.clinic.clinicId}</code> and upserts{' '}
                <code className="font-mono">/clinic_admins/{'{uid}'}</code> with{' '}
                <code className="font-mono">isOwner: true</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="p-1.5 rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-[11px] text-sky-950">
            <span className="truncate">
              Want to manage <strong>{panel.clinic.name}</strong> with your current Master Admin login?
            </span>
            <button
              type="button"
              onClick={() => {
                setAssignUid(actor.uid);
                if (actor.email) setAssignEmail(actor.email);
                if (!assignDisplayName.trim()) setAssignDisplayName('Master Admin');
              }}
              className="min-h-[30px] px-2.5 rounded-md border border-sky-400 bg-white text-[11px] font-semibold text-sky-950 hover:bg-sky-100 shrink-0"
            >
              Use my account ({actor.email || 'UID'})
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Owner Firebase Auth UID *</label>
              <input
                type="text"
                required
                value={assignUid}
                onChange={(e) => setAssignUid(e.target.value)}
                placeholder="Verified Auth UID"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Owner Email *</label>
              <input
                type="email"
                required
                value={assignEmail}
                onChange={(e) => setAssignEmail(e.target.value)}
                placeholder="owner@clinic.com"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Display Name (optional)</label>
              <input
                type="text"
                maxLength={120}
                value={assignDisplayName}
                onChange={(e) => setAssignDisplayName(e.target.value)}
                placeholder="Dr. / Owner Name"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPanel({ kind: 'none' })}
              className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] px-5 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-2 disabled:opacity-70"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Assign Owner</span>
            </button>
          </div>
        </form>
      )}

      {/* Clinic list */}
      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading clinics from Firestore...</span>
        </div>
      ) : clinics.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center space-y-2">
          <Building2 className="w-7 h-7 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            No clinic documents found in Firestore yet
          </p>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Click <strong>Add New Clinic</strong> above to register your first clinic once updated
            Firestore rules are published.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {clinics.map((c) => {
            const svc = c.managementService;
            const mode = svc?.mode || 'SELF_MANAGED';
            const isAuthorized = mode === 'NORTHFOLD_MANAGED' && svc?.ownerAuthorized === true;
            const paymentStatus = svc?.paymentStatus || 'not_applicable';

            return (
              <div
                key={c.clinicId}
                className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 truncate">{c.name}</h3>
                    <p className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                      id: {c.clinicId} · prefix: {c.bookingPrefix || '—'}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                      STATUS_BADGE[c.status] || STATUS_BADGE.setup_pending
                    }`}
                  >
                    {c.status}
                  </span>
                </div>

                <div className="text-[11px] text-slate-600 space-y-1 border-t border-slate-100 pt-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Owner:</span>
                    <span className="font-mono text-slate-800 truncate">
                      {c.ownerEmail || c.ownerUid || 'Unassigned'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Service Mode:</span>
                    <span className="font-mono text-slate-800">{mode}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Northfold Ops:</span>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        isAuthorized ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {isAuthorized ? (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Authorized
                        </>
                      ) : (
                        'Locked (owner consent required)'
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Charge / Payment:</span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="font-mono text-slate-800">
                        INR {svc?.serviceChargeAmount ?? 0}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                          PAYMENT_BADGE[paymentStatus]
                        }`}
                      >
                        {paymentStatus}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openManagePanel(c)}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    Manage
                  </button>
                  <button
                    type="button"
                    onClick={() => openOwnerPanel(c)}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Owner
                  </button>
                  {actor.email && c.ownerUid !== actor.uid && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleQuickAssignSelf(c)}
                      className="min-h-[34px] px-3 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Assign Me
                    </button>
                  )}
                  {onOpenClinicAdmin && (
                    <button
                      type="button"
                      onClick={() => onOpenClinicAdmin(c.slug)}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 ml-auto"
                    >
                      <span>Admin Portal</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recent Platform Audit Logs */}
      {logs.length > 0 && (
        <div className="pt-3 border-t border-slate-200 space-y-2.5">
          <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-slate-500" />
            <span>Recent Platform Audit Activity</span>
          </h3>
          <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 bg-white">
            {logs.map((log) => (
              <div key={log.logId} className="px-3.5 py-2.5 text-xs flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-slate-800">{log.action}</span>
                  <span className="text-slate-500 mx-1.5">·</span>
                  <span className="font-mono text-slate-600">{log.targetId}</span>
                  <p className="text-[11px] text-slate-600 mt-0.5 break-words">{log.summary}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { signOut, type User } from 'firebase/auth';
import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import {
  AlertCircle,
  Banknote,
  Calendar,
  CheckCircle2,
  CreditCard,
  Download,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Stethoscope,
  Trash2,
  Users,
  Wallet,
} from 'lucide-react';
import {
  deleteAppointmentAtomic,
  resolveNextAvailableSession,
  updateAppointmentPaymentAtomic,
  updateAppointmentStatusAtomic,
} from '../lib/bookingService';
import { resolveClinicCollectionPaths } from '../lib/clinicCollectionPaths';
import { CLINIC_INFO } from '../lib/clinicData';
import { formatReadableDate, formatShortDate, getTodayIST } from '../lib/dateUtils';
import { auth, db, formatFirestoreErrorForUser } from '../lib/firebase';
import { statusLabel } from '../lib/i18n';
import { downloadAppointmentsCsv, downloadDoctorReportPdf } from '../lib/pdfService';
import type { DoctorPhotoImportDraft } from '../lib/saasServiceInterfaces';
import type {
  Appointment,
  AuditLog,
  BookingResult,
  BookingStatus,
  Clinic,
  ClinicSettings,
  DailySlot,
  Doctor,
  Holiday,
  Language,
  PatientPaymentMode,
  PatientPaymentStatus,
  Schedule,
} from '../types';
import { AdminDoctorsTab } from './AdminDoctorsTab';
import { AdminQrTab } from './AdminQrTab';
import { AdminSchedulesTab } from './AdminSchedulesTab';
import { AppointmentSlipModal } from './AppointmentSlipModal';
import { BookingModal } from './BookingModal';
import { TenantDoctorsManager } from './TenantDoctorsManager';

type AdminTab = 'overview' | 'patients' | 'qr' | 'schedules' | 'doctors' | 'audit';

interface Props {
  clinic?: Clinic;
  user: User;
  doctors: Doctor[];
  schedules: Schedule[];
  slotsById: Record<string, DailySlot>;
  holidays: Holiday[];
  settings: ClinicSettings | null;
  lang: Language;
  onToggleLang: () => void;
  onLoggedOut: () => void;
  onRefreshPublic: () => Promise<void>;
  clinicHealthWarning?: string | null;
  photoDrafts?: DoctorPhotoImportDraft[];
  onAddPhotoDrafts?: (drafts: DoctorPhotoImportDraft[]) => void;
  onRemovePhotoDraft?: (key: string) => void;
}

function getEffectivePaymentStatus(apt: Appointment): PatientPaymentStatus {
  if (apt.paymentStatus === 'paid' || apt.paymentStatus === 'waived' || apt.paymentStatus === 'unpaid') {
    return apt.paymentStatus;
  }
  return 'unpaid';
}

function computeCollectionStats(rows: Appointment[], feeLookup: Record<string, number>) {
  let arrivedCount = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let waivedCount = 0;
  let cashTotal = 0;
  let upiTotal = 0;
  let cardTotal = 0;
  let pendingTotal = 0;

  for (const apt of rows) {
    if (apt.bookingStatus === 'arrived') arrivedCount++;
    if (apt.bookingStatus === 'cancelled') continue;
    const fee =
      typeof apt.feeAmount === 'number' && Number.isFinite(apt.feeAmount)
        ? apt.feeAmount
        : feeLookup[apt.doctorId] ?? 0;
    const pStatus = getEffectivePaymentStatus(apt);
    if (pStatus === 'paid') {
      paidCount++;
      const mode = apt.paymentMode || 'cash';
      if (mode === 'upi') upiTotal += fee;
      else if (mode === 'card') cardTotal += fee;
      else cashTotal += fee;
    } else if (pStatus === 'waived') {
      waivedCount++;
    } else {
      unpaidCount++;
      pendingTotal += fee;
    }
  }

  return {
    totalPatients: rows.length,
    activeCount: rows.filter((a) => a.bookingStatus !== 'cancelled').length,
    arrivedCount,
    paidCount,
    unpaidCount,
    waivedCount,
    cashTotal,
    upiTotal,
    cardTotal,
    collectedTotal: cashTotal + upiTotal + cardTotal,
    pendingTotal,
  };
}

export function AdminDashboard({
  clinic,
  user,
  doctors,
  schedules,
  slotsById,
  holidays,
  settings,
  lang,
  onToggleLang,
  onLoggedOut,
  onRefreshPublic,
  clinicHealthWarning,
  photoDrafts = [],
  onAddPhotoDrafts,
  onRemovePhotoDraft,
}: Props) {
  const paths = useMemo(() => resolveClinicCollectionPaths(clinic), [clinic]);
  const isLegacy = paths.isLegacyRoot;
  const clinicDisplayName = isLegacy
    ? CLINIC_INFO.clinicName
    : clinic?.name || 'Clinic';
  const clinicDisplayNameBn = isLegacy
    ? CLINIC_INFO.clinicNameBn
    : clinic?.nameBn || clinic?.name || 'ক্লিনিক';
  const clinicDisplayAddress = isLegacy
    ? CLINIC_INFO.address
    : clinic?.address || '';
  const clinicFilePrefix = useMemo(() => {
    if (isLegacy) return 'Surokkha';
    const raw = (clinic?.name || clinic?.slug || 'Clinic').replace(/[^a-zA-Z0-9]+/g, '-');
    return raw.replace(/^-|-$/g, '') || 'Clinic';
  }, [isLegacy, clinic?.name, clinic?.slug]);

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [schedulePrefill, setSchedulePrefill] = useState<{
    doctorId: string;
    openAdd: boolean;
  } | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [actionBanner, setActionBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Appointment | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Appointment | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Reception Fee Collection Modal
  const [paymentTarget, setPaymentTarget] = useState<Appointment | null>(null);
  const [paymentAmountInput, setPaymentAmountInput] = useState('');
  const [paymentModeInput, setPaymentModeInput] = useState<PatientPaymentMode>('cash');
  const [markArrivedInput, setMarkArrivedInput] = useState(true);
  const [savingPayment, setSavingPayment] = useState(false);

  // Patient list filters & automatic date organization (Asia/Kolkata)
  const todayStr = getTodayIST();
  const [dateScope, setDateScope] = useState<'all' | 'today' | 'upcoming' | 'history'>('today');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDoctor, setFilterDoctor] = useState('all');
  const [filterSession, setFilterSession] = useState('all');
  const [filterDate, setFilterDate] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | BookingStatus>('all');
  const [filterPayment, setFilterPayment] = useState<'all' | PatientPaymentStatus>('all');
  const [lastAptDoc, setLastAptDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreApts, setHasMoreApts] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Walk-In Modal
  const [walkInDoctorId, setWalkInDoctorId] = useState<string | null>(null);
  const [slipResult, setSlipResult] = useState<BookingResult | null>(null);

  const PAGE_SIZE = 300;

  const formatLoadError = useCallback(
    (err: unknown): string => {
      const code =
        err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code.replace(/^firestore\//, '')
          : '';
      const raw = err instanceof Error ? err.message : String(err);
      if (code === 'permission-denied' || raw.toLowerCase().includes('permission')) {
        return lang === 'bn'
          ? `অ্যাপয়েন্টমেন্ট লোড করা যায়নি (permission-denied)। আপনার বর্তমান অ্যাকাউন্ট (${user.uid}) এখনও ${clinicDisplayName} ক্লিনিকের Owner/Admin হিসেবে যুক্ত নেই। /master পেজে গিয়ে এই ক্লিনিকে আপনার UID ও ইমেইল যুক্ত করুন, তারপর Refresh করুন।`
          : `Could not load appointments (permission-denied). Your signed-in account (${user.uid}) is not assigned as ${clinicDisplayName} owner/admin in Firestore yet. Open /master, assign your UID to this clinic, and click Refresh.`;
      }
      return lang === 'bn'
        ? `অ্যাপয়েন্টমেন্ট লোড করতে সমস্যা হয়েছে: ${raw}`
        : `Failed to load appointments: ${raw}`;
    },
    [lang, user.uid, clinicDisplayName]
  );

  const fetchAdminData = useCallback(async () => {
    setLoadingData(true);
    setLoadError(null);
    try {
      const [aptResult, logResult] = await Promise.allSettled([
        getDocs(
          query(collection(db, paths.appointments), orderBy('createdAt', 'desc'), limit(PAGE_SIZE))
        ),
        getDocs(query(collection(db, paths.auditLogs), orderBy('createdAt', 'desc'), limit(80))),
      ]);

      if (aptResult.status === 'fulfilled') {
        const aptSnap = aptResult.value;
        setAppointments(aptSnap.docs.map((d) => d.data() as Appointment));
        setLastAptDoc(aptSnap.docs.length > 0 ? aptSnap.docs[aptSnap.docs.length - 1] : null);
        setHasMoreApts(aptSnap.docs.length === PAGE_SIZE);
      } else {
        console.error('Failed to load appointments:', aptResult.reason);
        setAppointments([]);
        setLastAptDoc(null);
        setHasMoreApts(false);
        setLoadError(formatLoadError(aptResult.reason));
      }

      if (logResult.status === 'fulfilled') {
        setAuditLogs(logResult.value.docs.map((d) => d.data() as AuditLog));
      } else {
        console.error('Failed to load audit_logs:', logResult.reason);
        setAuditLogs([]);
      }
    } finally {
      setLoadingData(false);
    }
  }, [formatLoadError, paths.appointments, paths.auditLogs]);

  const loadOlderAppointments = useCallback(async () => {
    if (!lastAptDoc || loadingMore) return;
    setLoadingMore(true);
    try {
      const moreSnap = await getDocs(
        query(
          collection(db, paths.appointments),
          orderBy('createdAt', 'desc'),
          startAfter(lastAptDoc),
          limit(PAGE_SIZE)
        )
      );
      const olderRows = moreSnap.docs.map((d) => d.data() as Appointment);
      setAppointments((prev) => {
        const seen = new Set(prev.map((a) => a.appointmentId));
        return [...prev, ...olderRows.filter((a) => !seen.has(a.appointmentId))];
      });
      setLastAptDoc(moreSnap.docs.length > 0 ? moreSnap.docs[moreSnap.docs.length - 1] : lastAptDoc);
      setHasMoreApts(moreSnap.docs.length === PAGE_SIZE);
    } catch (err) {
      console.error('Failed to load older appointments:', err);
      setLoadError(formatLoadError(err));
    } finally {
      setLoadingMore(false);
    }
  }, [lastAptDoc, loadingMore, formatLoadError, paths.appointments]);

  useEffect(() => {
    void fetchAdminData();
  }, [fetchAdminData]);

  const handleRefreshAll = useCallback(async () => {
    await Promise.all([onRefreshPublic(), fetchAdminData()]);
  }, [onRefreshPublic, fetchAdminData]);

  const feeLookup = useMemo(() => {
    const map: Record<string, number> = {};
    for (const d of doctors) {
      map[d.doctorId] =
        typeof d.consultationFee === 'number' && Number.isFinite(d.consultationFee)
          ? d.consultationFee
          : 0;
    }
    return map;
  }, [doctors]);

  function getAppointmentFee(apt: Appointment): number {
    if (typeof apt.feeAmount === 'number' && Number.isFinite(apt.feeAmount)) {
      return apt.feeAmount;
    }
    return feeLookup[apt.doctorId] ?? 0;
  }

  function openPaymentModal(apt: Appointment) {
    const defaultFee = getAppointmentFee(apt);
    setPaymentTarget(apt);
    setPaymentAmountInput(String(defaultFee > 0 ? defaultFee : ''));
    setPaymentModeInput(apt.paymentMode || 'cash');
    setMarkArrivedInput(apt.bookingStatus === 'confirmed');
  }

  async function handleSavePayment(nextPaymentStatus: PatientPaymentStatus) {
    if (!paymentTarget) return;
    const parsedFee = paymentAmountInput.trim() === '' ? 0 : Number(paymentAmountInput);
    if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 100000) {
      setActionBanner({
        type: 'error',
        message:
          lang === 'bn'
            ? 'সঠিক ফি পরিমাণ লিখুন (০ থেকে ১০০,০০০ টাকার মধ্যে)।'
            : 'Please enter a valid fee amount between 0 and 100,000.',
      });
      return;
    }

    setSavingPayment(true);
    setUpdatingId(paymentTarget.appointmentId);
    setActionBanner(null);
    try {
      await updateAppointmentPaymentAtomic(
        paymentTarget,
        {
          paymentStatus: nextPaymentStatus,
          paymentMode: paymentModeInput,
          feeAmount: parsedFee,
          markArrivedIfConfirmed: markArrivedInput,
        },
        user.uid,
        user.email,
        clinic
      );
      const targetSerial = String(paymentTarget.serialNumber).padStart(2, '0');
      const targetName = paymentTarget.patientName;
      setPaymentTarget(null);
      await handleRefreshAll();
      setActionBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? nextPaymentStatus === 'paid'
              ? `সিরিয়াল #${targetSerial} (${targetName}) — ₹${parsedFee} (${paymentModeInput.toUpperCase()}) জমা নেওয়া হয়েছে।`
              : nextPaymentStatus === 'waived'
              ? `সিরিয়াল #${targetSerial} (${targetName}) — ফি মওকুফ (Waived) করা হয়েছে।`
              : `সিরিয়াল #${targetSerial} (${targetName}) — পেমেন্ট বকেয়া (Unpaid) করা হয়েছে।`
            : nextPaymentStatus === 'paid'
            ? `Collected ₹${parsedFee} (${paymentModeInput.toUpperCase()}) for Serial #${targetSerial} (${targetName}).`
            : `Updated payment status for Serial #${targetSerial} (${targetName}) to ${nextPaymentStatus.toUpperCase()}.`,
      });
    } catch (err) {
      setActionBanner({
        type: 'error',
        message: formatFirestoreErrorForUser(err, 'Failed to update payment.', lang),
      });
    } finally {
      setSavingPayment(false);
      setUpdatingId(null);
    }
  }

  async function handleStatusChange(apt: Appointment, nextStatus: BookingStatus, reason = '') {
    setUpdatingId(apt.appointmentId);
    setActionBanner(null);
    try {
      await updateAppointmentStatusAtomic(
        apt,
        nextStatus,
        reason || apt.notes || '',
        user.uid,
        user.email,
        clinic
      );
      await handleRefreshAll();
      setActionBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `সিরিয়াল #${String(apt.serialNumber).padStart(2, '0')} (${apt.patientName}) — অবস্থা আপডেট হয়েছে: ${statusLabel(nextStatus, 'bn')}।`
            : `Updated Serial #${String(apt.serialNumber).padStart(2, '0')} (${apt.patientName}) to ${statusLabel(nextStatus, 'en')}.`,
      });
    } catch (err) {
      setActionBanner({
        type: 'error',
        message: formatFirestoreErrorForUser(err, 'Failed to update appointment status.', lang),
      });
    } finally {
      setUpdatingId(null);
    }
  }

  async function confirmCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await handleStatusChange(cancelTarget, 'cancelled', cancelReason.trim());
      setCancelTarget(null);
      setCancelReason('');
    } finally {
      setCancelling(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setActionBanner(null);
    try {
      await deleteAppointmentAtomic(
        deleteTarget,
        deleteReason.trim(),
        user.uid,
        user.email,
        clinic
      );
      const deletedSerial = String(deleteTarget.serialNumber).padStart(2, '0');
      const deletedName = deleteTarget.patientName;
      setDeleteTarget(null);
      setDeleteReason('');
      await handleRefreshAll();
      setActionBanner({
        type: 'success',
        message:
          lang === 'bn'
            ? `সিরিয়াল #${deletedSerial} (${deletedName}) স্থায়ীভাবে মুছে ফেলা হয়েছে।`
            : `Permanently deleted Serial #${deletedSerial} (${deletedName}).`,
      });
    } catch (err) {
      setActionBanner({
        type: 'error',
        message: formatFirestoreErrorForUser(err, 'Failed to delete appointment.', lang),
      });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const kpis = useMemo(() => {
    const todayTotal = appointments.filter((a) => a.appointmentDate === todayStr).length;
    const todayActive = appointments.filter(
      (a) => a.appointmentDate === todayStr && a.bookingStatus !== 'cancelled'
    ).length;
    const upcoming = appointments.filter((a) => a.appointmentDate > todayStr).length;
    const history = appointments.filter((a) => a.appointmentDate < todayStr).length;
    const confirmed = appointments.filter((a) => a.bookingStatus === 'confirmed').length;
    const completed = appointments.filter((a) => a.bookingStatus === 'completed').length;
    const cancelled = appointments.filter((a) => a.bookingStatus === 'cancelled').length;
    return {
      todayTotal,
      todayActive,
      upcoming,
      history,
      confirmed,
      completed,
      cancelled,
      doctors: doctors.length,
    };
  }, [appointments, doctors.length, todayStr]);

  // Doctor-wise session summary (strictly never inventing capacities!)
  const doctorSummaries = useMemo(() => {
    return doctors
      .slice()
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((docObj) => {
        const docScheds = schedules
          .filter((s) => s.doctorId === docObj.doctorId)
          .sort((a, b) => a.startTime.localeCompare(b.startTime));
        const confirmedForDoc = appointments.filter(
          (a) => a.doctorId === docObj.doctorId && a.bookingStatus !== 'cancelled'
        ).length;
        const todayForDoc = appointments.filter(
          (a) =>
            a.doctorId === docObj.doctorId &&
            a.appointmentDate === todayStr &&
            a.bookingStatus !== 'cancelled'
        ).length;
        return { doctor: docObj, schedules: docScheds, confirmedForDoc, todayForDoc };
      });
  }, [doctors, schedules, appointments, todayStr]);

  // Date-wise appointment counts
  const dateWiseCounts = useMemo(() => {
    const map = new Map<string, { total: number; active: number; cancelled: number }>();
    for (const apt of appointments) {
      const entry = map.get(apt.appointmentDate) || { total: 0, active: 0, cancelled: 0 };
      entry.total++;
      if (apt.bookingStatus === 'cancelled') entry.cancelled++;
      else entry.active++;
      map.set(apt.appointmentDate, entry);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 12);
  }, [appointments]);

  const todayStats = useMemo(
    () =>
      computeCollectionStats(
        appointments.filter((a) => a.appointmentDate === todayStr),
        feeLookup
      ),
    [appointments, todayStr, feeLookup]
  );

  const filteredAppointments = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return appointments
      .filter((a) => {
        if (filterDate) {
          if (a.appointmentDate !== filterDate) return false;
        } else {
          if (dateScope === 'today' && a.appointmentDate !== todayStr) return false;
          if (dateScope === 'upcoming' && a.appointmentDate <= todayStr) return false;
          if (dateScope === 'history' && a.appointmentDate >= todayStr) return false;
        }
        if (filterDoctor !== 'all' && a.doctorId !== filterDoctor) return false;
        if (filterSession !== 'all' && a.sessionId !== filterSession) return false;
        if (filterStatus !== 'all' && a.bookingStatus !== filterStatus) return false;
        if (filterPayment !== 'all' && getEffectivePaymentStatus(a) !== filterPayment) return false;
        if (!q) return true;
        return (
          a.patientName.toLowerCase().includes(q) ||
          a.patientPhone.includes(q) ||
          a.confirmationId.toLowerCase().includes(q) ||
          a.doctorName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const dateCmp =
          dateScope === 'history'
            ? b.appointmentDate.localeCompare(a.appointmentDate)
            : a.appointmentDate.localeCompare(b.appointmentDate);
        return (
          dateCmp ||
          a.doctorName.localeCompare(b.doctorName) ||
          a.serialNumber - b.serialNumber
        );
      });
  }, [
    appointments,
    searchTerm,
    filterDoctor,
    filterSession,
    filterDate,
    filterStatus,
    filterPayment,
    dateScope,
    todayStr,
  ]);

  const filteredStats = useMemo(
    () => computeCollectionStats(filteredAppointments, feeLookup),
    [filteredAppointments, feeLookup]
  );

  const availableSessions = useMemo(() => {
    return schedules
      .filter((s) => filterDoctor === 'all' || s.doctorId === filterDoctor)
      .sort((a, b) => a.label.localeCompare(b.label) || a.startTime.localeCompare(b.startTime));
  }, [schedules, filterDoctor]);

  const selectedSessionObj =
    filterSession !== 'all' ? schedules.find((s) => s.sessionId === filterSession) || null : null;

  const selectedDoctorObj =
    filterDoctor !== 'all' ? doctors.find((d) => d.doctorId === filterDoctor) || null : null;

  const selectedDoctorTiming = useMemo(() => {
    if (!selectedDoctorObj) return '';
    const times = schedules
      .filter((s) => s.doctorId === selectedDoctorObj.doctorId)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map((s) => `${s.label}: ${s.displayTime}`);
    return times.join(' | ');
  }, [selectedDoctorObj, schedules]);

  const scopeLabel = filterDate
    ? formatShortDate(filterDate)
    : dateScope === 'today'
    ? `Today (${formatShortDate(todayStr)})`
    : dateScope === 'upcoming'
    ? 'Upcoming Appointments'
    : dateScope === 'history'
    ? 'Appointment History'
    : 'All Dates';

  const listTitle = selectedDoctorObj
    ? `${selectedDoctorObj.name}${selectedSessionObj ? ` (${selectedSessionObj.label})` : ''} — ${scopeLabel}`
    : `${selectedSessionObj ? `${selectedSessionObj.label} — ` : ''}Patient List — ${scopeLabel}`;

  const listSubtitle = `${selectedDoctorTiming ? `Chamber: ${selectedDoctorTiming}  |  ` : ''}Total: ${filteredStats.totalPatients}  |  Paid: ${filteredStats.paidCount}  |  Unpaid: ${filteredStats.unpaidCount}  |  Collected: Rs. ${filteredStats.collectedTotal}  |  Pending: Rs. ${filteredStats.pendingTotal}`;

  const navItems: { id: AdminTab; labelBn: string; labelEn: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', labelBn: 'ড্যাশবোর্ড', labelEn: 'Dashboard', icon: LayoutDashboard },
    { id: 'patients', labelBn: 'রোগীর তালিকা ও ফি', labelEn: 'Patients & Fees', icon: Users },
    { id: 'qr', labelBn: 'ক্লিনিক QR কোড', labelEn: 'Clinic QR Code', icon: QrCode },
    { id: 'schedules', labelBn: 'সময়সূচি ও ছুটি', labelEn: 'Schedules', icon: Calendar },
    { id: 'doctors', labelBn: 'ডাক্তার ও ফি', labelEn: 'Doctors & Fees', icon: Stethoscope },
    { id: 'audit', labelBn: 'অডিট লগ', labelEn: 'Audit Logs', icon: History },
  ];

  const walkInDoctor = doctors.find((d) => d.doctorId === walkInDoctorId) || null;

  return (
    <div className="min-h-screen bg-[#F4F8FC] text-[#0F2238] flex flex-col">
      {/* Independent Dark-Navy Admin Header */}
      <header className="sticky top-0 z-30 bg-[#072947] text-white px-4 sm:px-6 h-16 flex items-center justify-between gap-3 no-print">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldCheck className="w-5 h-5 text-[#9EC0DF] shrink-0" />
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold truncate">
              {lang === 'bn'
                ? `${clinicDisplayNameBn} অ্যাডমিন ড্যাশবোর্ড`
                : `${clinicDisplayName} Admin Dashboard`}
            </h1>
            <p className="text-[11px] text-[#B8D4EF] truncate hidden sm:block">
              {user.email || 'Authorized Administrator'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[38px] px-3 rounded-lg border border-white/25 bg-white/10 text-xs font-semibold text-white hover:bg-white/20 whitespace-nowrap"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
          <button
            type="button"
            onClick={handleRefreshAll}
            aria-label="Refresh"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-white/25 bg-white/10 text-white hover:bg-white/20"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={async () => {
              await signOut(auth);
              onLoggedOut();
            }}
            className="min-h-[38px] px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{lang === 'bn' ? 'লগআউট' : 'Logout'}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex flex-col lg:flex-row max-w-7xl w-full mx-auto">
        {/* Sidebar / Horizontal Mobile Tabs */}
        <aside className="lg:w-56 bg-white lg:bg-transparent border-b lg:border-b-0 lg:border-r border-slate-200 p-2 lg:p-4 no-print overflow-x-auto">
          <nav className="flex lg:flex-col gap-1 min-w-max lg:min-w-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`min-h-[42px] px-3.5 py-2 rounded-lg text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#0B3B66] text-white'
                      : 'text-slate-700 hover:bg-white lg:hover:bg-slate-200/60'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{lang === 'bn' ? item.labelBn : item.labelEn}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Content */}
        <main className="flex-1 p-4 sm:p-6 space-y-6 min-w-0">
          {clinicHealthWarning && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs sm:text-sm text-amber-950 flex items-start gap-2.5 no-print">
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
              <p className="font-medium leading-relaxed break-words">{clinicHealthWarning}</p>
            </div>
          )}
          {loadError && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs sm:text-sm text-red-900 flex flex-col sm:flex-row sm:items-start justify-between gap-3 no-print">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-700" />
                <p className="font-medium leading-relaxed break-words">{loadError}</p>
              </div>
              <button
                type="button"
                onClick={handleRefreshAll}
                className="shrink-0 min-h-[38px] px-3.5 rounded-lg border border-red-300 bg-white text-xs font-semibold text-red-900 hover:bg-red-100 inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{lang === 'bn' ? 'আবার চেষ্টা করুন' : 'Retry'}</span>
              </button>
            </div>
          )}

          {/* TAB 1: SIMPLE MOBILE DASHBOARD OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* Quick Actions */}
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => setWalkInDoctorId(doctors[0]?.doctorId || null)}
                  className="min-h-[44px] px-4 rounded-lg bg-[#15803D] text-white text-sm font-semibold hover:bg-[#166534] inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{lang === 'bn' ? 'ওয়াক-ইন বুকিং' : 'Add Walk-In Patient'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFilterDate(todayStr);
                    setActiveTab('patients');
                  }}
                  className="min-h-[44px] px-4 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-1.5"
                >
                  <Users className="w-4 h-4" />
                  <span>{lang === 'bn' ? 'আজকের রোগীর তালিকা' : "Today's Patient List"}</span>
                </button>
              </div>

              {/* Three Primary Date-Organized Sections */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  {
                    scope: 'today' as const,
                    titleBn: 'আজকের অ্যাপয়েন্টমেন্ট',
                    titleEn: "Today's Appointments",
                    count: kpis.todayTotal,
                    subBn: `${kpis.todayActive} সক্রিয় · ${formatShortDate(todayStr)}`,
                    subEn: `${kpis.todayActive} active · ${formatShortDate(todayStr)}`,
                  },
                  {
                    scope: 'upcoming' as const,
                    titleBn: 'আসন্ন অ্যাপয়েন্টমেন্ট',
                    titleEn: 'Upcoming Appointments',
                    count: kpis.upcoming,
                    subBn: 'আজকের পরের তারিখসমূহ',
                    subEn: 'Scheduled after today',
                  },
                  {
                    scope: 'history' as const,
                    titleBn: 'অ্যাপয়েন্টমেন্ট ইতিহাস',
                    titleEn: 'Appointment History',
                    count: kpis.history,
                    subBn: 'স্থায়ীভাবে সংরক্ষিত পূর্ববর্তী বুকিং',
                    subEn: 'Past records preserved permanently',
                  },
                ].map((card) => (
                  <button
                    key={card.scope}
                    type="button"
                    onClick={() => {
                      setFilterDate('');
                      setDateScope(card.scope);
                      setActiveTab('patients');
                    }}
                    className="text-left bg-white border border-slate-200 hover:border-[#0B3B66] rounded-xl p-4 transition-colors"
                  >
                    <p className="text-xs font-semibold text-[#0E4D85]">
                      {lang === 'bn' ? card.titleBn : card.titleEn}
                    </p>
                    <p className="text-3xl font-bold text-[#0B3B66] font-mono tabular-nums mt-1">
                      {card.count}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1">
                      {lang === 'bn' ? card.subBn : card.subEn}
                    </p>
                  </button>
                ))}
              </div>

              {/* Today's Fee Collection Summary Card */}
              <section className="bg-white border border-emerald-200 rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm sm:text-base font-bold text-[#0F2238] inline-flex items-center gap-2">
                    <Wallet className="w-4 h-4 text-[#15803D]" />
                    <span>
                      {lang === 'bn'
                        ? `আজকের হিসাব ও ফি কালেকশন (${formatShortDate(todayStr)})`
                        : `Today's Collection Summary (${formatShortDate(todayStr)})`}
                    </span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterDate(todayStr);
                      setFilterPayment('all');
                      setActiveTab('patients');
                    }}
                    className="text-xs font-semibold text-[#0B3B66] hover:underline"
                  >
                    {lang === 'bn' ? 'রিসেপশনে ফি জমা নিন →' : 'Open Reception Desk →'}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3">
                    <p className="text-[11px] font-semibold text-emerald-800">
                      {lang === 'bn' ? 'মোট আদায় (Paid)' : 'Total Collected'}
                    </p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-[#15803D] mt-0.5">
                      ₹{todayStats.collectedTotal}
                    </p>
                    <p className="text-[11px] text-emerald-900/80 mt-0.5 tabular-nums">
                      {lang === 'bn'
                        ? `${todayStats.paidCount} জন পরিশোধ করেছে`
                        : `${todayStats.paidCount} paid`}
                    </p>
                  </div>
                  <div className="rounded-lg bg-amber-50 border border-amber-200 p-3">
                    <p className="text-[11px] font-semibold text-amber-900">
                      {lang === 'bn' ? 'বকেয়া ফি (Unpaid)' : 'Pending Fees'}
                    </p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-amber-800 mt-0.5">
                      ₹{todayStats.pendingTotal}
                    </p>
                    <p className="text-[11px] text-amber-900/80 mt-0.5 tabular-nums">
                      {lang === 'bn'
                        ? `${todayStats.unpaidCount} জন বাকি`
                        : `${todayStats.unpaidCount} unpaid`}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F4F8FC] border border-slate-200 p-3">
                    <p className="text-[11px] font-semibold text-slate-600">
                      {lang === 'bn' ? 'মাধ্যম অনুযায়ী আদায়' : 'By Payment Mode'}
                    </p>
                    <div className="text-xs font-mono tabular-nums text-[#0F2238] mt-1 space-y-0.5">
                      <div>Cash: <strong>₹{todayStats.cashTotal}</strong></div>
                      <div>UPI: <strong>₹{todayStats.upiTotal}</strong> · Card: <strong>₹{todayStats.cardTotal}</strong></div>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#F4F8FC] border border-slate-200 p-3">
                    <p className="text-[11px] font-semibold text-slate-600">
                      {lang === 'bn' ? 'উপস্থিত ও মওকুফ' : 'Arrived & Waived'}
                    </p>
                    <div className="text-xs font-mono tabular-nums text-[#0F2238] mt-1 space-y-0.5">
                      <div>{lang === 'bn' ? 'উপস্থিত:' : 'Arrived:'} <strong>{todayStats.arrivedCount}</strong></div>
                      <div>{lang === 'bn' ? 'মওকুফ:' : 'Waived:'} <strong>{todayStats.waivedCount}</strong></div>
                    </div>
                  </div>
                </div>
              </section>

              {/* KPI Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-px bg-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {[
                  { labelBn: 'মোট বুকিং', labelEn: 'Total Bookings', val: appointments.length },
                  { labelBn: 'নিশ্চিত', labelEn: 'Confirmed', val: kpis.confirmed },
                  { labelBn: 'সম্পন্ন', labelEn: 'Completed', val: kpis.completed },
                  { labelBn: 'বাতিল', labelEn: 'Cancelled', val: kpis.cancelled },
                  { labelBn: 'মোট ডাক্তার', labelEn: 'Doctors', val: kpis.doctors },
                ].map((stat) => (
                  <div key={stat.labelEn} className="bg-white p-4">
                    <p className="text-xs text-slate-600">
                      {lang === 'bn' ? stat.labelBn : stat.labelEn}
                    </p>
                    <p className="text-2xl font-bold text-[#0B3B66] font-mono tabular-nums mt-1">
                      {stat.val}
                    </p>
                  </div>
                ))}
              </div>

              {/* Doctor-wise Counts & Session Status */}
              <section className="space-y-3">
                <h2 className="text-base sm:text-lg font-bold text-[#0F2238]">
                  {lang === 'bn'
                    ? 'ডাক্তার ভিত্তিক বুকিং ও সেশন অবস্থা'
                    : 'Doctor-Wise Counts & Session Status'}
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {doctorSummaries.map(({ doctor, schedules: docScheds, confirmedForDoc, todayForDoc }) => (
                    <div
                      key={doctor.doctorId}
                      className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#0F2238] leading-snug">
                            {lang === 'bn' ? doctor.nameBn : doctor.name}
                          </p>
                          <p className="text-xs text-slate-600">{doctor.specialty}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs text-slate-500">
                            {lang === 'bn' ? 'মোট / আজ' : 'Total / Today'}
                          </p>
                          <p className="text-sm font-bold font-mono tabular-nums text-[#0B3B66]">
                            {confirmedForDoc} / {todayForDoc}
                          </p>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100 border-t border-slate-100">
                        {docScheds.map((sched) => {
                          const sRes = resolveNextAvailableSession(sched, slotsById, holidays);
                          return (
                            <div key={sched.sessionId} className="pt-2.5 pb-1.5 text-xs space-y-0.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#0F2238]">
                                  {lang === 'bn' ? sched.labelBn : sched.label} ({sched.displayTime})
                                </span>
                                <span
                                  className={`font-bold ${
                                    sched.isEnabled ? 'text-[#15803D]' : 'text-red-700'
                                  }`}
                                >
                                  {sched.isEnabled
                                    ? lang === 'bn'
                                      ? 'চালু'
                                      : 'Open'
                                    : lang === 'bn'
                                    ? 'বন্ধ'
                                    : 'Closed'}
                                </span>
                              </div>
                              {sRes.nextDate && (
                                <p className="text-slate-600 tabular-nums">
                                  {lang === 'bn' ? 'পরবর্তী:' : 'Next:'}{' '}
                                  {formatShortDate(sRes.nextDate)} ·{' '}
                                  {lang === 'bn' ? 'বুকিং:' : 'Booked:'}{' '}
                                  <strong>{sRes.bookedCount}</strong>
                                  {sRes.maxCapacity > 0
                                    ? ` · ${lang === 'bn' ? 'খালি:' : 'Remaining:'} ${sRes.remaining}/${sRes.maxCapacity}`
                                    : ''}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setFilterDoctor(doctor.doctorId);
                          setFilterDate('');
                          setDateScope('all');
                          setActiveTab('patients');
                        }}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-[#F4F8FC] text-xs font-semibold text-[#0B3B66] hover:bg-[#E8F1FA]"
                      >
                        {lang === 'bn' ? 'রোগীর তালিকা দেখুন →' : 'View Patient List →'}
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* Date-wise Counts */}
              <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
                <h2 className="text-base font-bold text-[#0F2238]">
                  {lang === 'bn' ? 'তারিখ ভিত্তিক বুকিং সংখ্যা' : 'Date-Wise Appointment Counts'}
                </h2>
                {dateWiseCounts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">
                    {lang === 'bn'
                      ? 'এখনও কোনো অ্যাপয়েন্টমেন্ট বুক হয়নি।'
                      : 'No appointments booked yet.'}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 text-sm">
                    {dateWiseCounts.map(([dateStr, counts]) => (
                      <button
                        key={dateStr}
                        type="button"
                        onClick={() => {
                          setFilterDoctor('all');
                          setFilterDate(dateStr);
                          setActiveTab('patients');
                        }}
                        className="w-full py-2.5 flex items-center justify-between gap-4 hover:bg-[#F8FBFE] text-left"
                      >
                        <span className="font-semibold text-[#0F2238]">
                          {formatReadableDate(dateStr, lang)}
                        </span>
                        <span className="text-xs font-mono tabular-nums text-[#0B3B66] font-bold">
                          {counts.active} {lang === 'bn' ? 'সক্রিয়' : 'active'}
                          {counts.cancelled > 0
                            ? ` · ${counts.cancelled} ${lang === 'bn' ? 'বাতিল' : 'cancelled'}`
                            : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: DOCTOR-WISE PATIENT LIST + PRINT & PDF */}
          {activeTab === 'patients' && (
            <div className="space-y-4">
              {actionBanner && (
                <div
                  className={`rounded-xl border p-3.5 text-xs sm:text-sm flex items-start gap-2.5 no-print ${
                    actionBanner.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {actionBanner.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#15803D]" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
                  )}
                  <span className="font-medium leading-relaxed">{actionBanner.message}</span>
                </div>
              )}
              {/* Filter & Action Toolbar */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 no-print">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <h2 className="text-base sm:text-lg font-bold text-[#0F2238]">
                    {lang === 'bn' ? 'রোগীর তালিকা ও ইতিহাস' : 'Appointments & History'}
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      setWalkInDoctorId(
                        filterDoctor !== 'all' ? filterDoctor : doctors[0]?.doctorId || null
                      )
                    }
                    className="min-h-[42px] px-4 rounded-lg bg-[#15803D] text-white text-xs font-semibold hover:bg-[#166534] inline-flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{lang === 'bn' ? 'ওয়াক-ইন রোগী যোগ করুন' : 'Add Walk-In Patient'}</span>
                  </button>
                </div>

                {/* Automatic Date Organization Tabs (No auto-completion, no deletion!) */}
                <div className="flex flex-wrap gap-1.5 border-b border-slate-100 pb-3">
                  {[
                    { id: 'today' as const, labelBn: `আজকের (${kpis.todayTotal})`, labelEn: `Today's (${kpis.todayTotal})` },
                    { id: 'upcoming' as const, labelBn: `আসন্ন (${kpis.upcoming})`, labelEn: `Upcoming (${kpis.upcoming})` },
                    { id: 'history' as const, labelBn: `ইতিহাস (${kpis.history})`, labelEn: `History (${kpis.history})` },
                    { id: 'all' as const, labelBn: `সব (${appointments.length})`, labelEn: `All (${appointments.length})` },
                  ].map((seg) => {
                    const active = !filterDate && dateScope === seg.id;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        onClick={() => {
                          setFilterDate('');
                          setDateScope(seg.id);
                        }}
                        className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold border transition-colors ${
                          active
                            ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {lang === 'bn' ? seg.labelBn : seg.labelEn}
                      </button>
                    );
                  })}
                </div>

                {dateScope === 'history' && !filterDate && (
                  <p className="text-[11px] text-slate-600 bg-[#F4F8FC] border border-[#CFE0F2] rounded-lg px-3 py-2">
                    {lang === 'bn'
                      ? 'পূর্ববর্তী তারিখের সব রেকর্ড এখানে স্থায়ীভাবে সংরক্ষিত থাকে এবং কখনোই স্বয়ংক্রিয়ভাবে মুছে যায় না বা Completed হয়ে যায় না।'
                      : 'Past appointments are preserved permanently in Cloud Firestore. Passing a date moves records here automatically without changing status or deleting data.'}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                  <select
                    value={filterDoctor}
                    onChange={(e) => {
                      setFilterDoctor(e.target.value);
                      setFilterSession('all');
                    }}
                    className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="all">{lang === 'bn' ? 'সব ডাক্তার' : 'All Doctors'}</option>
                    {doctors.map((d) => (
                      <option key={d.doctorId} value={d.doctorId}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={filterSession}
                    onChange={(e) => setFilterSession(e.target.value)}
                    className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="all">{lang === 'bn' ? 'সব সেশন' : 'All Sessions'}</option>
                    {availableSessions.map((s) => (
                      <option key={s.sessionId} value={s.sessionId}>
                        {lang === 'bn' ? s.labelBn : s.label} ({s.displayTime})
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-1.5">
                    <input
                      type="date"
                      value={filterDate}
                      onChange={(e) => setFilterDate(e.target.value)}
                      className="flex-1 min-w-0 min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    />
                    {filterDate && (
                      <button
                        type="button"
                        onClick={() => setFilterDate('')}
                        className="min-h-[44px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder={
                        lang === 'bn' ? 'নাম বা মোবাইল নম্বর...' : 'Search name or mobile...'
                      }
                      className="w-full min-h-[44px] pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm"
                    />
                  </div>
                  <select
                    value={filterStatus}
                    onChange={(e) => setFilterStatus(e.target.value as 'all' | BookingStatus)}
                    className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="all">{lang === 'bn' ? 'সব অবস্থা' : 'All Statuses'}</option>
                    <option value="confirmed">{statusLabel('confirmed', lang)}</option>
                    <option value="arrived">{statusLabel('arrived', lang)}</option>
                    <option value="completed">{statusLabel('completed', lang)}</option>
                    <option value="cancelled">{statusLabel('cancelled', lang)}</option>
                    <option value="no_show">{statusLabel('no_show', lang)}</option>
                  </select>
                  <select
                    value={filterPayment}
                    onChange={(e) =>
                      setFilterPayment(e.target.value as 'all' | PatientPaymentStatus)
                    }
                    className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="all">{lang === 'bn' ? 'সব পেমেন্ট' : 'All Payments'}</option>
                    <option value="paid">{lang === 'bn' ? 'পরিশোধিত (Paid)' : 'Paid'}</option>
                    <option value="unpaid">{lang === 'bn' ? 'বকেয়া (Unpaid)' : 'Unpaid'}</option>
                    <option value="waived">{lang === 'bn' ? 'মওকুফ (Waived)' : 'Waived'}</option>
                  </select>
                </div>

                {/* Print, PDF & CSV Buttons */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="min-h-[46px] px-4 rounded-lg border-2 border-[#0B3B66] bg-white text-[#0B3B66] text-xs sm:text-sm font-bold hover:bg-[#F0F6FC] inline-flex items-center justify-center gap-2 uppercase"
                  >
                    <Printer className="w-4 h-4 shrink-0" />
                    <span>{lang === 'bn' ? 'প্রিন্ট করুন' : 'Print List'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadDoctorReportPdf(
                        listTitle,
                        listSubtitle,
                        filteredAppointments,
                        `${clinicFilePrefix}-${filterDoctor}-${filterDate || dateScope}.pdf`,
                        clinic,
                        feeLookup
                      )
                    }
                    className="min-h-[46px] px-4 rounded-lg bg-[#0B3B66] text-white text-xs sm:text-sm font-bold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-2 uppercase"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>{lang === 'bn' ? 'PDF ডাউনলোড' : 'Download PDF'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadAppointmentsCsv(
                        `${clinicFilePrefix}-${filterDoctor}-${filterDate || dateScope}.csv`,
                        filteredAppointments,
                        feeLookup
                      )
                    }
                    className="min-h-[46px] px-4 rounded-lg border border-slate-300 bg-white text-[#0F2238] text-xs sm:text-sm font-bold hover:bg-slate-50 inline-flex items-center justify-center gap-2 uppercase"
                  >
                    <FileSpreadsheet className="w-4 h-4 shrink-0" />
                    <span>{lang === 'bn' ? 'CSV এক্সপোর্ট' : 'Export CSV'}</span>
                  </button>
                </div>
              </div>

              {/* Printable Sheet Container */}
              <div className="print-sheet bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
                <div className="border-b border-slate-200 pb-3 mb-4 space-y-2">
                  <div>
                    <h3 className="text-base sm:text-lg font-bold text-[#0B3B66]">
                      {clinicDisplayName}
                    </h3>
                    {clinicDisplayAddress && (
                      <p className="text-xs text-slate-600">{clinicDisplayAddress}</p>
                    )}
                    <p className="text-xs font-semibold text-[#0F2238] mt-1">
                      {listTitle} · {listSubtitle}
                    </p>
                  </div>

                  {/* Filtered Accounting & Fee Summary (also prints!) */}
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-1 text-xs">
                    <div className="rounded-lg bg-[#F4F8FC] border border-slate-200 px-3 py-2">
                      <span className="text-slate-600 block text-[11px]">
                        {lang === 'bn' ? 'মোট রোগী' : 'Total Patients'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-[#0B3B66]">
                        {filteredStats.totalPatients}
                      </strong>
                    </div>
                    <div className="rounded-lg bg-[#F4F8FC] border border-slate-200 px-3 py-2">
                      <span className="text-slate-600 block text-[11px]">
                        {lang === 'bn' ? 'উপস্থিত' : 'Arrived'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-[#0B3B66]">
                        {filteredStats.arrivedCount}
                      </strong>
                    </div>
                    <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
                      <span className="text-emerald-800 block text-[11px]">
                        {lang === 'bn' ? 'পরিশোধিত' : 'Paid'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-[#15803D]">
                        {filteredStats.paidCount}
                      </strong>
                    </div>
                    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                      <span className="text-amber-900 block text-[11px]">
                        {lang === 'bn' ? 'বকেয়া' : 'Unpaid'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-amber-800">
                        {filteredStats.unpaidCount}
                      </strong>
                    </div>
                    <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
                      <span className="text-emerald-800 block text-[11px]">
                        {lang === 'bn' ? 'মোট আদায়' : 'Collected'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-[#15803D]">
                        ₹{filteredStats.collectedTotal}
                      </strong>
                      <span className="block text-[10px] text-emerald-900/80 font-mono tabular-nums">
                        C:₹{filteredStats.cashTotal} U:₹{filteredStats.upiTotal} Cd:₹{filteredStats.cardTotal}
                      </span>
                    </div>
                    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                      <span className="text-amber-900 block text-[11px]">
                        {lang === 'bn' ? 'বকেয়া টাকা' : 'Pending ₹'}
                      </span>
                      <strong className="text-base font-mono tabular-nums text-amber-800">
                        ₹{filteredStats.pendingTotal}
                      </strong>
                    </div>
                  </div>
                </div>

                {loadingData ? (
                  <p className="py-10 text-center text-sm text-slate-500">
                    {lang === 'bn' ? 'লোড হচ্ছে...' : 'Loading patient list...'}
                  </p>
                ) : filteredAppointments.length === 0 ? (
                  <div className="py-10 text-center space-y-3">
                    <p className="text-sm text-slate-500">
                      {lang === 'bn'
                        ? 'নির্বাচিত ফিল্টারে কোনো রোগী পাওয়া যায়নি।'
                        : 'No appointments found matching these filters.'}
                    </p>
                    {!filterDate && dateScope === 'today' && kpis.upcoming > 0 && (
                      <button
                        type="button"
                        onClick={() => setDateScope('upcoming')}
                        className="min-h-[38px] px-4 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85]"
                      >
                        {lang === 'bn'
                          ? `আসন্ন বুকিং দেখুন (${kpis.upcoming})`
                          : `View Upcoming Bookings (${kpis.upcoming})`}
                      </button>
                    )}
                    {!filterDate && dateScope === 'today' && kpis.upcoming === 0 && appointments.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setDateScope('all')}
                        className="min-h-[38px] px-4 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85]"
                      >
                        {lang === 'bn'
                          ? `সব বুকিং দেখুন (${appointments.length})`
                          : `View All Bookings (${appointments.length})`}
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Mobile Card View (hidden on print & md+) */}
                    <div className="space-y-3 md:hidden no-print">
                      {filteredAppointments.map((apt) => {
                        const fee = getAppointmentFee(apt);
                        const pStatus = getEffectivePaymentStatus(apt);
                        return (
                          <div
                            key={apt.appointmentId}
                            className="border border-slate-200 rounded-xl p-3.5 space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <span className="font-mono font-bold text-[#0B3B66] text-base mr-2 tabular-nums">
                                  #{String(apt.serialNumber).padStart(2, '0')}
                                </span>
                                <span className="font-bold text-[#0F2238] text-sm">
                                  {apt.patientName}
                                </span>
                                <p className="text-xs font-mono text-slate-600 mt-0.5 tabular-nums">
                                  {apt.patientPhone} · {apt.confirmationId}
                                </p>
                              </div>
                              <div className="flex flex-col items-end gap-1 shrink-0">
                                <span
                                  className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                                    apt.bookingStatus === 'cancelled'
                                      ? 'bg-red-50 text-red-700'
                                      : apt.bookingStatus === 'completed'
                                      ? 'bg-[#E8F1FA] text-[#0B3B66]'
                                      : 'bg-emerald-50 text-[#15803D]'
                                  }`}
                                >
                                  {statusLabel(apt.bookingStatus, lang)}
                                </span>
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                                    pStatus === 'paid'
                                      ? 'bg-emerald-100 text-emerald-900'
                                      : pStatus === 'waived'
                                      ? 'bg-slate-100 text-slate-700'
                                      : 'bg-amber-100 text-amber-900'
                                  }`}
                                >
                                  {fee > 0 ? `₹${fee} · ` : ''}
                                  {pStatus === 'paid'
                                    ? `PAID (${(apt.paymentMode || 'cash').toUpperCase()})`
                                    : pStatus === 'waived'
                                    ? 'WAIVED'
                                    : 'UNPAID'}
                                </span>
                              </div>
                            </div>
                            <p className="text-xs text-slate-600">
                              {apt.doctorName} · {formatShortDate(apt.appointmentDate)} ·{' '}
                              {apt.appointmentTime}
                            </p>
                            {apt.bookingStatus !== 'cancelled' && (
                              <button
                                type="button"
                                disabled={updatingId === apt.appointmentId}
                                onClick={() => openPaymentModal(apt)}
                                className={`w-full min-h-[40px] px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${
                                  pStatus === 'paid'
                                    ? 'border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                                    : 'bg-[#15803D] text-white hover:bg-[#166534]'
                                }`}
                              >
                                <Banknote className="w-4 h-4 shrink-0" />
                                <span>
                                  {pStatus === 'paid'
                                    ? lang === 'bn'
                                      ? 'পেমেন্ট পরিবর্তন করুন'
                                      : 'Edit Payment'
                                    : lang === 'bn'
                                    ? `ফি জমা নিন / Paid করুন${fee > 0 ? ` (₹${fee})` : ''}`
                                    : `Collect Fee / Mark Paid${fee > 0 ? ` (₹${fee})` : ''}`}
                                </span>
                              </button>
                            )}
                            <div className="flex items-center gap-2 pt-0.5">
                              <select
                                disabled={updatingId === apt.appointmentId}
                                value={apt.bookingStatus}
                                onChange={(e) => {
                                  const next = e.target.value as BookingStatus;
                                  if (next === 'cancelled') {
                                    setCancelTarget(apt);
                                    setCancelReason('');
                                  } else {
                                    handleStatusChange(apt, next);
                                  }
                                }}
                                className="flex-1 min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                              >
                                <option value="confirmed">{statusLabel('confirmed', lang)}</option>
                                <option value="arrived">{statusLabel('arrived', lang)}</option>
                                <option value="completed">{statusLabel('completed', lang)}</option>
                                <option value="no_show">{statusLabel('no_show', lang)}</option>
                                <option value="cancelled">{statusLabel('cancelled', lang)}</option>
                              </select>
                              <a
                                href={`tel:${apt.patientPhone}`}
                                className="min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-[#0B3B66] inline-flex items-center"
                              >
                                {lang === 'bn' ? 'কল' : 'Call'}
                              </a>
                              <button
                                type="button"
                                disabled={updatingId === apt.appointmentId || deleting}
                                onClick={() => {
                                  setDeleteTarget(apt);
                                  setDeleteReason('');
                                }}
                                aria-label={lang === 'bn' ? 'মুছে ফেলুন' : 'Delete booking'}
                                className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 inline-flex items-center justify-center disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Desktop + Print Table */}
                    <div className="hidden md:block print:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-300 bg-[#F4F8FC] text-[#0F2238]">
                            <th className="py-2.5 px-2.5 font-semibold">SL</th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'রোগী' : 'Patient Name'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'মোবাইল' : 'Mobile'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'ডাক্তার ও সেশন' : 'Doctor & Session'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'তারিখ ও সময়' : 'Date & Time'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold text-right">
                              {lang === 'bn' ? 'ফি' : 'Fee'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'পেমেন্ট' : 'Payment'}
                            </th>
                            <th className="py-2.5 px-2.5 font-semibold">
                              {lang === 'bn' ? 'অবস্থা' : 'Status'}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {filteredAppointments.map((apt) => {
                            const fee = getAppointmentFee(apt);
                            const pStatus = getEffectivePaymentStatus(apt);
                            return (
                              <tr key={apt.appointmentId}>
                                <td className="py-2.5 px-2.5 font-mono font-bold text-[#0B3B66] tabular-nums whitespace-nowrap">
                                  #{String(apt.serialNumber).padStart(2, '0')}
                                </td>
                                <td className="py-2.5 px-2.5">
                                  <div className="font-semibold text-[#0F2238]">{apt.patientName}</div>
                                  <div className="text-[11px] font-mono text-slate-500">
                                    {apt.confirmationId}
                                  </div>
                                </td>
                                <td className="py-2.5 px-2.5 font-mono tabular-nums whitespace-nowrap">
                                  {apt.patientPhone}
                                </td>
                                <td className="py-2.5 px-2.5">
                                  <div className="font-medium text-[#0F2238]">{apt.doctorName}</div>
                                  <div className="text-[11px] text-slate-500">{apt.sessionLabel}</div>
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap tabular-nums">
                                  <div>{formatShortDate(apt.appointmentDate)}</div>
                                  <div className="text-[11px] text-slate-500">{apt.appointmentTime}</div>
                                </td>
                                <td className="py-2.5 px-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                                  {fee > 0 ? `₹${fee}` : '—'}
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  <span
                                    className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                                      pStatus === 'paid'
                                        ? 'bg-emerald-100 text-emerald-900'
                                        : pStatus === 'waived'
                                        ? 'bg-slate-100 text-slate-700'
                                        : 'bg-amber-100 text-amber-900'
                                    }`}
                                  >
                                    {pStatus === 'paid'
                                      ? `PAID (${(apt.paymentMode || 'cash').toUpperCase()})`
                                      : pStatus === 'waived'
                                      ? 'WAIVED'
                                      : 'UNPAID'}
                                  </span>
                                  {apt.bookingStatus !== 'cancelled' && (
                                    <button
                                      type="button"
                                      disabled={updatingId === apt.appointmentId}
                                      onClick={() => openPaymentModal(apt)}
                                      className="print:hidden block mt-1 text-[11px] font-semibold text-[#0B3B66] hover:underline disabled:opacity-50"
                                    >
                                      {pStatus === 'paid'
                                        ? lang === 'bn'
                                          ? 'পরিবর্তন'
                                          : 'Edit'
                                        : lang === 'bn'
                                        ? 'ফি নিন'
                                        : 'Collect Fee'}
                                    </button>
                                  )}
                                </td>
                                <td className="py-2.5 px-2.5 whitespace-nowrap">
                                  <span className="hidden print:inline font-semibold">
                                    {statusLabel(apt.bookingStatus, lang)}
                                  </span>
                                  <div className="print:hidden flex items-center gap-1.5">
                                    <select
                                      disabled={updatingId === apt.appointmentId}
                                      value={apt.bookingStatus}
                                      onChange={(e) => {
                                        const next = e.target.value as BookingStatus;
                                        if (next === 'cancelled') {
                                          setCancelTarget(apt);
                                          setCancelReason('');
                                        } else {
                                          handleStatusChange(apt, next);
                                        }
                                      }}
                                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
                                    >
                                      <option value="confirmed">{statusLabel('confirmed', lang)}</option>
                                      <option value="arrived">{statusLabel('arrived', lang)}</option>
                                      <option value="completed">{statusLabel('completed', lang)}</option>
                                      <option value="no_show">{statusLabel('no_show', lang)}</option>
                                      <option value="cancelled">{statusLabel('cancelled', lang)}</option>
                                    </select>
                                    <button
                                      type="button"
                                      disabled={updatingId === apt.appointmentId || deleting}
                                      onClick={() => {
                                        setDeleteTarget(apt);
                                        setDeleteReason('');
                                      }}
                                      aria-label={lang === 'bn' ? 'মুছে ফেলুন' : 'Delete booking'}
                                      title={lang === 'bn' ? 'স্থায়ীভাবে মুছে ফেলুন' : 'Delete permanently'}
                                      className="min-h-[36px] min-w-[36px] rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 inline-flex items-center justify-center disabled:opacity-50"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {hasMoreApts && (
                      <div className="mt-4 pt-3 border-t border-slate-200 flex justify-center no-print">
                        <button
                          type="button"
                          disabled={loadingMore}
                          onClick={loadOlderAppointments}
                          className="min-h-[42px] px-5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B3B66] hover:bg-[#F4F8FC] inline-flex items-center gap-2 disabled:opacity-60"
                        >
                          {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>
                            {lang === 'bn'
                              ? 'আরও পুরোনো রেকর্ড লোড করুন'
                              : 'Load Older Records from Firestore'}
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === 'qr' && (
            <AdminQrTab
              clinic={clinic}
              settings={settings}
              lang={lang}
              adminUid={user.uid}
              adminEmail={user.email}
              onRefresh={handleRefreshAll}
            />
          )}

          {activeTab === 'schedules' && (
            <AdminSchedulesTab
              clinic={clinic}
              doctors={doctors}
              schedules={schedules}
              holidays={holidays}
              lang={lang}
              adminUid={user.uid}
              adminEmail={user.email}
              onRefresh={handleRefreshAll}
              initialDoctorId={schedulePrefill?.doctorId}
              initialOpenAdd={schedulePrefill?.openAdd}
              onConsumeInitial={() => setSchedulePrefill(null)}
            />
          )}

          {activeTab === 'doctors' && (
            isLegacy || !clinic ? (
              <AdminDoctorsTab
                clinic={clinic}
                doctors={doctors}
                lang={lang}
                adminUid={user.uid}
                adminEmail={user.email}
                onRefresh={handleRefreshAll}
              />
            ) : (
              <TenantDoctorsManager
                clinic={clinic}
                lang={lang}
                adminUid={user.uid}
                adminEmail={user.email}
                schedules={schedules}
                onSetScheduleForDoctor={(doctorId) => {
                  setSchedulePrefill({ doctorId, openAdd: true });
                  setActiveTab('schedules');
                }}
                photoDrafts={photoDrafts}
                onAddPhotoDrafts={onAddPhotoDrafts}
                onRemovePhotoDraft={onRemovePhotoDraft}
                onDoctorsChanged={handleRefreshAll}
              />
            )
          )}

          {activeTab === 'audit' && (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              <div className="p-4 border-b border-slate-200">
                <h2 className="text-base font-bold text-[#0F2238]">
                  {lang === 'bn' ? 'অডিট লগ' : 'Audit Trail'}
                </h2>
              </div>
              {auditLogs.length === 0 ? (
                <p className="p-6 text-sm text-slate-500">
                  {lang === 'bn' ? 'কোনো অডিট এন্ট্রি নেই।' : 'No audit entries yet.'}
                </p>
              ) : (
                auditLogs.map((log) => (
                  <div key={log.logId} className="p-4 text-xs space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#0B3B66]">{log.action}</span>
                      <span className="text-slate-500 font-mono">
                        {log.actorEmail || log.actorUid}
                      </span>
                    </div>
                    <p className="text-slate-700">{log.summary}</p>
                  </div>
                ))
              )}
            </div>
          )}
        </main>
      </div>

      {/* Cancel Confirmation Modal (with optional audit reason) */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-[#0F2238]">
              {lang === 'bn' ? 'বুকিং বাতিল নিশ্চিত করুন' : 'Confirm Booking Cancellation'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              #{String(cancelTarget.serialNumber).padStart(2, '0')} · {cancelTarget.patientName} (
              {cancelTarget.doctorName}, {formatShortDate(cancelTarget.appointmentDate)})
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {lang === 'bn' ? 'বাতিলের কারণ (অডিট রেকর্ডের জন্য)' : 'Cancellation Reason (for audit log)'}
              </label>
              <input
                type="text"
                maxLength={200}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={lang === 'bn' ? 'যেমন: রোগীর অনুরোধে বাতিল' : 'e.g. Patient requested cancellation'}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
              >
                {lang === 'bn' ? 'ফিরে যান' : 'Keep Booking'}
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={confirmCancel}
                className="min-h-[42px] px-4 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 inline-flex items-center gap-1.5 disabled:opacity-70"
              >
                {cancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{lang === 'bn' ? 'বাতিল করুন' : 'Cancel Booking'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-red-200 p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-red-900">
              {lang === 'bn' ? 'বুকিং স্থায়ীভাবে মুছে ফেলবেন?' : 'Delete Booking Permanently?'}
            </h3>
            <p className="text-xs text-slate-700 leading-relaxed">
              #{String(deleteTarget.serialNumber).padStart(2, '0')} · <strong>{deleteTarget.patientName}</strong> ({deleteTarget.patientPhone}) — {deleteTarget.doctorName}, {formatShortDate(deleteTarget.appointmentDate)}
            </p>
            <p className="text-[11px] text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {lang === 'bn'
                ? 'এটি আর ফিরিয়ে আনা যাবে না। বুকিং, রিসিপ্ট ও লক মুছে যাবে এবং অডিট লগে রেকর্ড থাকবে।'
                : 'This cannot be undone. The appointment, receipt, and duplicate lock will be removed and logged in the audit trail.'}
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {lang === 'bn' ? 'কারণ (ঐচ্ছিক, অডিট লগের জন্য)' : 'Reason (optional, for audit log)'}
              </label>
              <input
                type="text"
                maxLength={200}
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder={lang === 'bn' ? 'যেমন: টেস্ট বুকিং' : 'e.g. Test booking'}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 disabled:opacity-60"
              >
                {lang === 'bn' ? 'ফিরে যান' : 'Keep'}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDelete}
                className="min-h-[42px] px-4 rounded-lg bg-red-700 text-white text-xs font-semibold hover:bg-red-800 inline-flex items-center gap-1.5 disabled:opacity-70"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <Trash2 className="w-3.5 h-3.5" />
                <span>{lang === 'bn' ? 'স্থায়ীভাবে মুছুন' : 'Delete Permanently'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reception Fee Collection Modal */}
      {paymentTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 no-print">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-xl">
            <div>
              <h3 className="text-base font-bold text-[#0F2238]">
                {lang === 'bn' ? 'রিসেপশনে ফি জমা ও চেক-ইন' : 'Collect Consultation Fee'}
              </h3>
              <p className="text-xs text-slate-600 mt-1">
                #{String(paymentTarget.serialNumber).padStart(2, '0')} ·{' '}
                <strong>{paymentTarget.patientName}</strong> ({paymentTarget.patientPhone})
              </p>
              <p className="text-[11px] text-slate-500">
                {paymentTarget.doctorName} · {formatShortDate(paymentTarget.appointmentDate)} ·{' '}
                {paymentTarget.appointmentTime}
              </p>
            </div>

            <div>
              <label
                htmlFor="collect-fee-amount"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                {lang === 'bn' ? 'ফি পরিমাণ (₹)' : 'Fee Amount (INR ₹)'}
              </label>
              <input
                id="collect-fee-amount"
                type="number"
                min={0}
                max={100000}
                step="1"
                value={paymentAmountInput}
                onChange={(e) => setPaymentAmountInput(e.target.value)}
                placeholder="500"
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-base font-mono font-bold text-[#0F2238]"
              />
            </div>

            <div>
              <p className="text-xs font-semibold text-slate-700 mb-1.5">
                {lang === 'bn' ? 'পেমেন্ট মাধ্যম' : 'Payment Mode'}
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'cash' as const, label: 'Cash', icon: Banknote },
                    { id: 'upi' as const, label: 'UPI', icon: Smartphone },
                    { id: 'card' as const, label: 'Card', icon: CreditCard },
                  ]
                ).map((mode) => {
                  const Icon = mode.icon;
                  const active = paymentModeInput === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setPaymentModeInput(mode.id)}
                      className={`min-h-[42px] px-3 rounded-lg border text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        active
                          ? 'bg-[#0B3B66] text-white border-[#0B3B66]'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{mode.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {paymentTarget.bookingStatus === 'confirmed' && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none bg-[#F4F8FC] border border-slate-200 rounded-lg px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={markArrivedInput}
                  onChange={(e) => setMarkArrivedInput(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-[#0B3B66]"
                />
                <span>
                  {lang === 'bn'
                    ? 'ফি জমা নেওয়ার সাথে সাথে রোগীকে "উপস্থিত (Arrived)" চিহ্নিত করুন'
                    : 'Auto-mark patient as Arrived (Check-In) when paid'}
                </span>
              </label>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={savingPayment}
                onClick={() => void handleSavePayment('paid')}
                className="w-full min-h-[46px] px-4 rounded-lg bg-[#15803D] text-white text-sm font-bold hover:bg-[#166534] inline-flex items-center justify-center gap-2 disabled:opacity-70"
              >
                {savingPayment && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {lang === 'bn' ? 'পরিশোধিত নিশ্চিত করুন (Confirm Paid)' : 'Confirm Paid'}
                </span>
              </button>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={savingPayment}
                  onClick={() => void handleSavePayment('waived')}
                  className="min-h-[40px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {lang === 'bn' ? 'মওকুফ (Waived)' : 'Waived'}
                </button>
                <button
                  type="button"
                  disabled={savingPayment}
                  onClick={() => void handleSavePayment('unpaid')}
                  className="min-h-[40px] px-2 rounded-lg border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                >
                  {lang === 'bn' ? 'বকেয়া (Unpaid)' : 'Unpaid'}
                </button>
                <button
                  type="button"
                  disabled={savingPayment}
                  onClick={() => setPaymentTarget(null)}
                  className="min-h-[40px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  {lang === 'bn' ? 'বন্ধ' : 'Close'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Walk-In Booking Modal */}
      {walkInDoctor && (
        <BookingModal
          clinic={clinic}
          doctor={walkInDoctor}
          doctors={doctors}
          onChangeDoctorId={setWalkInDoctorId}
          schedules={schedules}
          slotsById={slotsById}
          holidays={holidays}
          lang={lang}
          bookingSource="walk-in"
          onClose={() => setWalkInDoctorId(null)}
          onSuccess={async (result) => {
            setWalkInDoctorId(null);
            setSlipResult(result);
            await handleRefreshAll();
          }}
        />
      )}

      {slipResult && (
        <AppointmentSlipModal
          clinic={clinic}
          slip={slipResult}
          lang={lang}
          onClose={() => setSlipResult(null)}
        />
      )}
    </div>
  );
}

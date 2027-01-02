import type { Timestamp } from 'firebase/firestore';

export type Language = 'bn' | 'en';

export type SessionType = 'morning' | 'afternoon' | 'evening' | 'general';

export type BookingStatus = 'confirmed' | 'arrived' | 'completed' | 'cancelled' | 'no_show';

export type BookingSource = 'online' | 'walk-in';

export type PatientPaymentStatus = 'unpaid' | 'paid' | 'waived';

export type PatientPaymentMode = 'cash' | 'upi' | 'card';

export interface Doctor {
  clinicId?: string;
  doctorId: string;
  name: string;
  nameBn: string;
  specialty: string;
  specialtyBn: string;
  qualifications: string;
  professionalDetails?: string;
  professionalDetailsBn?: string;
  attachedHospital?: string;
  attachedHospitalBn?: string;
  chamberSummary?: string;
  chamberSummaryBn?: string;
  consultationFee?: number;
  showFeeToPatients?: boolean;
  displayOrder: number;
  isActive: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Schedule {
  clinicId?: string;
  sessionId: string;
  doctorId: string;
  label: string;
  labelBn: string;
  sessionType: SessionType;
  weekdays: number[]; // 1=Mon .. 6=Sat (0=Sun never allowed)
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  displayTime: string;
  displayTimeBn: string;
  maxCapacity: number; // 0 means open / no maximum limit configured
  isEnabled: boolean;
  specialDates?: string[];
  temporaryNote?: string;
  temporaryNoteBn?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DailySlot {
  clinicId?: string;
  slotId: string;
  doctorId: string;
  sessionId: string;
  appointmentDate: string; // YYYY-MM-DD
  maxCapacity: number;
  bookedCount: number;
  lastSerial: number;
  isOpen: boolean;
  updatedAt?: Timestamp;
}

export interface Appointment {
  clinicId?: string;
  appointmentId: string;
  confirmationId: string;
  patientName: string;
  patientPhone: string;
  doctorId: string;
  doctorName: string;
  doctorSpecialty: string;
  sessionId: string;
  sessionLabel: string;
  appointmentDate: string;
  appointmentTime: string;
  serialNumber: number;
  patientsAheadAtBooking: number;
  bookingStatus: BookingStatus;
  bookingSource: BookingSource;
  lookupHash: string;
  lockHash: string;
  verifyHash?: string;
  notes?: string;
  feeAmount?: number;
  paymentStatus?: PatientPaymentStatus;
  paymentMode?: PatientPaymentMode;
  paidAt?: Timestamp | null;
  collectedByUid?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface BookingLookupReceipt {
  clinicId?: string;
  appointmentId: string;
  confirmationId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  doctorSpecialty: string;
  sessionId: string;
  sessionLabel: string;
  appointmentDate: string;
  appointmentTime: string;
  serialNumber: number;
  patientsAheadAtBooking: number;
  bookingStatus: BookingStatus;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface BookingVerification {
  clinicId?: string;
  appointmentId: string;
  confirmationId: string;
  doctorId: string;
  doctorName: string;
  doctorSpecialty: string;
  sessionId: string;
  sessionLabel: string;
  appointmentDate: string;
  appointmentTime: string;
  serialNumber: number;
  bookingStatus: BookingStatus;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Holiday {
  clinicId?: string;
  holidayId: string;
  date: string; // YYYY-MM-DD
  scope: 'clinic' | 'doctor';
  doctorId?: string;
  reason: string;
  reasonBn?: string;
  createdAt?: Timestamp;
}

export interface ClinicSettings {
  clinicId?: string;
  clinicName: string;
  clinicNameBn: string;
  address: string;
  addressBn: string;
  appointmentPhone: string;
  medicinePhone: string;
  hours: string;
  weeklyHoliday: string;
  publicBookingUrl?: string;
  initialized: boolean;
  updatedAt?: Timestamp;
}

export interface AuditLog {
  logId: string;
  clinicId?: string;
  actorUid: string;
  actorEmail?: string;
  actorRole?: PlatformRole;
  managementModeAtAction?: ManagementMode;
  ownerAuthorizedAtAction?: boolean;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  createdAt?: Timestamp;
}

export interface ResolvedNextSession {
  status: 'available' | 'unconfigured' | 'disabled' | 'no_dates';
  nextDate: string | null;
  maxCapacity: number;
  bookedCount: number;
  lastSerial: number;
  remaining: number;
  skippedFullDates: string[];
  messageBn: string;
  messageEn: string;
}

export interface BookingResult {
  appointmentId: string;
  confirmationId: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
  doctorNameBn?: string;
  doctorSpecialty: string;
  doctorSpecialtyBn?: string;
  sessionId: string;
  sessionLabel: string;
  sessionLabelBn?: string;
  appointmentDate: string;
  appointmentTime: string;
  appointmentTimeBn?: string;
  serialNumber: number;
  patientsAheadAtBooking: number;
  bookingStatus: BookingStatus;
  bookingSource: BookingSource;
  verifyToken?: string;
  rolledOverFromDate?: string | null;
  feeAmount?: number;
  showFeeToPatients?: boolean;
}

export type DateSlotAvailability = 'available' | 'full' | 'locked_earlier' | 'unconfigured' | 'closed';

export interface UpcomingDateRow {
  date: string; // YYYY-MM-DD
  slotId: string;
  sessionId: string;
  maxCapacity: number;
  bookedCount: number;
  lastSerial: number;
  remaining: number;
  availability: DateSlotAvailability;
}

// ---------------------------------------------------------------------------
// Phase 1: Multi-Clinic SaaS Foundation Types
// Existing root-collection types above remain unchanged for legacy compatibility.
// ---------------------------------------------------------------------------

export type ClinicStatus = 'active' | 'setup_pending' | 'suspended' | 'archived';

export type ManagementMode = 'SELF_MANAGED' | 'NORTHFOLD_MANAGED';

export type ManagementAuthorizationScope =
  | 'doctors'
  | 'schedules'
  | 'capacity'
  | 'bookings'
  | 'settings';

export type ManagementBillingCycle =
  | 'none'
  | 'monthly'
  | 'quarterly'
  | 'annual'
  | 'one_time';

export type ManagementPaymentStatus =
  | 'not_applicable'
  | 'pending'
  | 'paid'
  | 'overdue'
  | 'waived';

export interface ClinicManagementService {
  mode: ManagementMode;
  /** Must be explicitly granted by the clinic owner before Master Admin can operate clinic data. */
  ownerAuthorized: boolean;
  authorizationScope: ManagementAuthorizationScope[];
  authorizedByUid?: string | null;
  authorizedAt?: Timestamp | string | null;
  revokedAt?: Timestamp | string | null;
  /** Must remain 0 when mode is SELF_MANAGED. */
  serviceChargeAmount: number;
  serviceChargeCurrency: 'INR';
  billingCycle: ManagementBillingCycle;
  paymentStatus: ManagementPaymentStatus;
  lastPaymentDate?: string | null; // YYYY-MM-DD
  billingNote?: string;
}

export interface ServiceAuthorizationEvent {
  eventId: string;
  clinicId: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: PlatformRole;
  eventType:
    | 'mode_changed'
    | 'authorization_granted'
    | 'authorization_revoked'
    | 'scope_updated'
    | 'charge_updated'
    | 'payment_status_updated';
  previousMode?: ManagementMode;
  nextMode?: ManagementMode;
  previousOwnerAuthorized?: boolean;
  nextOwnerAuthorized?: boolean;
  previousChargeAmount?: number;
  nextChargeAmount?: number;
  previousPaymentStatus?: ManagementPaymentStatus;
  nextPaymentStatus?: ManagementPaymentStatus;
  summary: string;
  createdAt?: Timestamp | string;
}

export interface ClinicStatsSummary {
  activeDoctorsCount: number;
  totalBookings: number;
  upcomingBookings: number;
  cancelledBookings: number;
  lastBookingDate?: string | null; // YYYY-MM-DD
  updatedAt?: Timestamp | string;
}

export type ClinicNoticeTone = 'info' | 'warning' | 'urgent';

export interface ClinicNotice {
  id: string;
  title: string;
  titleBn?: string;
  message: string;
  messageBn?: string;
  tone: ClinicNoticeTone;
  isActive: boolean;
  startsAt?: string; // ISO date or YYYY-MM-DD
  endsAt?: string; // ISO date or YYYY-MM-DD
}

export interface ClinicBranding {
  logoUrl?: string;
  bannerUrl?: string;
  primaryColor: string;
  accentColor: string;
  surfaceColor?: string;
  tagline?: string;
  taglineBn?: string;
}

export interface Clinic {
  clinicId: string;
  slug: string;
  name: string;
  nameBn: string;
  shortName?: string;
  shortNameBn?: string;
  status: ClinicStatus;
  /** True only for the existing root-collection clinic preserved in Phase 1. */
  isLegacyRoot?: boolean;
  branding: ClinicBranding;
  address: string;
  addressBn: string;
  phone: string;
  medicinePhone?: string;
  whatsappNumber?: string;
  email?: string;
  description?: string;
  descriptionBn?: string;
  openingHours: string;
  openingHoursBn?: string;
  /** 0 = Sunday .. 6 = Saturday */
  weeklyClosedDays: number[];
  additionalInfo?: string;
  additionalInfoBn?: string;
  notices: ClinicNotice[];
  /** Booking confirmation reference prefix (e.g. "SRK", "SUN"). */
  bookingPrefix: string;
  publicBookingUrl?: string;
  timezone: string;
  maxDoctors?: number;
  ownerUid?: string | null;
  ownerEmail?: string | null;
  managementService?: ClinicManagementService;
  statsSummary?: ClinicStatsSummary;
  createdAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
}

/**
 * Public-safe clinic profile stored at `/clinics/{clinicId}/public_profile/main`.
 * Strictly excludes ownerUid, ownerEmail, managementService, statsSummary, maxDoctors, and isLegacyRoot.
 */
export interface PublicClinicProfile {
  clinicId: string;
  slug: string;
  name: string;
  nameBn?: string;
  shortName?: string;
  shortNameBn?: string;
  status: ClinicStatus;
  branding?: ClinicBranding;
  contact?: Record<string, unknown>;
  address?: string;
  addressBn?: string;
  phone?: string;
  medicinePhone?: string;
  whatsappNumber?: string;
  email?: string;
  description?: string;
  descriptionBn?: string;
  openingHours?: string;
  openingHoursBn?: string;
  weeklyClosedDays?: number[];
  additionalInfo?: string;
  additionalInfoBn?: string;
  notices?: ClinicNotice[];
  bookingPrefix?: string;
  publicBookingUrl?: string;
  timezone?: string;
  updatedAt?: Timestamp | string;
}

/**
 * Private billing ledger record stored at `/clinics/{clinicId}/private_billing/{recordId}`.
 * Contains NO authorization flags; single source of truth remains `/clinics/{clinicId}.managementService`.
 */
export interface PrivateBillingRecord {
  recordId: string;
  clinicId: string;
  serviceChargeAmount: number;
  serviceChargeCurrency: 'INR';
  billingCycle: ManagementBillingCycle;
  paymentStatus: ManagementPaymentStatus;
  lastPaymentDate?: string | null; // YYYY-MM-DD
  billingNote?: string;
  updatedAt?: Timestamp | string;
}

export type ClinicDomainStatus = 'active' | 'pending' | 'disabled';

export interface ClinicDomain {
  hostname: string;
  clinicId: string;
  slug: string;
  isPrimary: boolean;
  status: ClinicDomainStatus;
  createdAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
}

export type PlatformRole = 'master_admin' | 'clinic_admin';

export type RoleAssignmentStatus = 'active' | 'suspended' | 'revoked';

export interface MasterAdmin {
  uid: string;
  username?: string;
  email: string;
  displayName?: string;
  role: 'master_admin';
  status: RoleAssignmentStatus;
  createdAt?: Timestamp | string;
  createdBy?: string;
  updatedAt?: Timestamp | string;
}

export interface ClinicAdmin {
  uid: string;
  username?: string;
  email: string;
  displayName?: string;
  role: 'clinic_admin';
  assignedClinicIds: string[];
  /** True when this account is the clinic owner authorized to grant/revoke Northfold management. */
  isOwner?: boolean;
  status: RoleAssignmentStatus;
  createdAt?: Timestamp | string;
  createdBy?: string;
  updatedAt?: Timestamp | string;
}

export type AuthorizationSource =
  | 'unauthenticated'
  | 'phase1_unactivated'
  | 'custom_claims'
  | 'firestore_registry';

export interface AuthorizedSessionRole {
  isAuthenticated: boolean;
  uid: string | null;
  role: PlatformRole | null;
  assignedClinicIds: string[];
  /** True only for clinic owners assigned in /clinic_admins/{uid} with isOwner: true. */
  isOwner?: boolean;
  /** True ONLY when backed by a verified Firestore role document or trusted claim. */
  verifiedByBackend: boolean;
  source: AuthorizationSource;
  username?: string;
  email?: string | null;
  emailVerified?: boolean;
  status?: RoleAssignmentStatus;
  /** Non-sensitive diagnostic code when reading the Firestore role document failed (never grants access). */
  roleReadError?: string;
}

export type TenantResolutionStatus = 'loading' | 'ready' | 'invalid' | 'suspended';

export type TenantResolutionSource =
  | 'url_slug'
  | 'hostname'
  | 'legacy_root'
  | 'registry_lookup';

export interface TenantContext {
  status: TenantResolutionStatus;
  clinic: Clinic | null;
  slug: string | null;
  source: TenantResolutionSource;
  isLegacyRoot: boolean;
  errorMessage: string | null;
  resolveBySlug: (slug: string | null) => Promise<void>;
  refreshTenant: () => Promise<void>;
}


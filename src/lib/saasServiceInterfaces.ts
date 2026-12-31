import type {
  Appointment,
  AuditLog,
  BookingStatus,
  Clinic,
  ClinicAdmin,
  ClinicBranding,
  ClinicDomain,
  ClinicNotice,
  ClinicStatus,
  Doctor,
  Holiday,
  Schedule,
} from '../types';

/**
 * Phase 1 SaaS Service Interfaces.
 *
 * These contracts define clean module boundaries for Phase 2+ without introducing
 * destructive operations, Firestore writes, or data migrations in Phase 1.
 */

export interface ClinicUsageMetrics {
  clinicId: string;
  activeDoctorsCount: number;
  totalBookingsCount: number;
  upcomingBookingsCount: number;
  lastBookingAt?: string;
}

export interface MasterAdminDashboardService {
  listClinics(): Promise<Clinic[]>;
  getClinic(clinicId: string): Promise<Clinic | null>;
  createClinic(input: Omit<Clinic, 'createdAt' | 'updatedAt'>): Promise<Clinic>;
  updateClinic(clinicId: string, patch: Partial<Clinic>): Promise<void>;
  setClinicStatus(clinicId: string, status: ClinicStatus, reason: string): Promise<void>;
  listClinicDomains(clinicId: string): Promise<ClinicDomain[]>;
  upsertClinicDomain(domain: ClinicDomain): Promise<void>;
  listClinicAdmins(clinicId?: string): Promise<ClinicAdmin[]>;
  getClinicUsageMetrics(clinicId: string): Promise<ClinicUsageMetrics>;
  listPlatformAuditLogs(limitCount?: number): Promise<AuditLog[]>;
}

export interface ClinicAdminDashboardService {
  getClinicProfile(clinicId: string): Promise<Clinic | null>;
  getSummaryMetrics(clinicId: string, referenceDate: string): Promise<{
    todayCount: number;
    upcomingCount: number;
    totalCount: number;
    activeDoctorsCount: number;
  }>;
  listAuditLogs(clinicId: string, limitCount?: number): Promise<AuditLog[]>;
}

export interface ClinicCustomizationService {
  updateBranding(clinicId: string, branding: Partial<ClinicBranding>): Promise<void>;
  updateProfileDetails(
    clinicId: string,
    patch: Partial<
      Pick<
        Clinic,
        | 'name'
        | 'nameBn'
        | 'shortName'
        | 'shortNameBn'
        | 'address'
        | 'addressBn'
        | 'phone'
        | 'medicinePhone'
        | 'whatsappNumber'
        | 'email'
        | 'description'
        | 'descriptionBn'
        | 'openingHours'
        | 'openingHoursBn'
        | 'weeklyClosedDays'
        | 'additionalInfo'
        | 'additionalInfoBn'
      >
    >
  ): Promise<void>;
  saveNotices(clinicId: string, notices: ClinicNotice[]): Promise<void>;
  uploadClinicAsset(
    clinicId: string,
    kind: 'logo' | 'banner',
    file: File
  ): Promise<{ url: string; storagePath: string }>;
}

export interface DoctorManagementService {
  listDoctors(clinicId: string): Promise<Doctor[]>;
  saveDoctor(clinicId: string, doctor: Omit<Doctor, 'createdAt' | 'updatedAt'>): Promise<void>;
  setDoctorActiveState(clinicId: string, doctorId: string, isActive: boolean): Promise<void>;
  /**
   * Implementations must check booking history first:
   * - If appointments exist, archive/deactivate instead of hard deleting.
   */
  archiveOrRemoveDoctor(
    clinicId: string,
    doctorId: string
  ): Promise<{ outcome: 'archived' | 'removed'; bookingCount: number }>;
  uploadDoctorPhoto(
    clinicId: string,
    doctorId: string,
    file: File
  ): Promise<{ url: string; storagePath: string }>;
}

export interface ScheduleManagementService {
  listSchedules(clinicId: string, doctorId?: string): Promise<Schedule[]>;
  saveSchedule(
    clinicId: string,
    schedule: Omit<Schedule, 'createdAt' | 'updatedAt'>
  ): Promise<void>;
  setScheduleEnabled(clinicId: string, sessionId: string, isEnabled: boolean): Promise<void>;
  listHolidays(clinicId: string): Promise<Holiday[]>;
  saveHoliday(clinicId: string, holiday: Omit<Holiday, 'createdAt'>): Promise<void>;
  removeHoliday(clinicId: string, holidayId: string): Promise<void>;
}

export interface PatientRecordSummary {
  clinicId: string;
  patientPhone: string;
  latestName: string;
  totalAppointments: number;
  lastVisitDate: string;
  appointmentIds: string[];
}

export interface PatientManagementService {
  listPatients(clinicId: string, searchTerm?: string): Promise<PatientRecordSummary[]>;
  listAppointments(
    clinicId: string,
    filters: {
      doctorId?: string;
      sessionId?: string;
      date?: string;
      status?: BookingStatus;
      limitCount?: number;
    }
  ): Promise<Appointment[]>;
  updateAppointmentStatus(
    clinicId: string,
    appointmentId: string,
    status: BookingStatus,
    notes?: string
  ): Promise<void>;
}

export interface ClinicQrCodeService {
  resolvePermanentBookingUrl(clinic: Clinic): string;
  generateQrDataUrl(bookingUrl: string, sizePx?: number): Promise<string>;
}

export interface ReportFilter {
  clinicId: string;
  fromDate?: string;
  toDate?: string;
  doctorId?: string;
  sessionId?: string;
}

export interface ClinicReportsService {
  exportAppointmentsCsv(filter: ReportFilter): Promise<Blob>;
  exportAppointmentsPdf(filter: ReportFilter, clinic: Clinic): Promise<Blob>;
  exportClinicSummaryCsv(clinicId: string, fromDate: string, toDate: string): Promise<Blob>;
}

export interface ArchivedRecordSnapshot {
  archiveId: string;
  clinicId: string;
  entityType: 'appointment' | 'doctor';
  originalId: string;
  reason: string;
  archivedByUid: string;
  archivedAt: string;
  backupExported: boolean;
  payload: Record<string, unknown>;
}

/**
 * Safety-first Demo Record Archive & Restore contract.
 * - Never auto-deletes records.
 * - Never classifies real patients as demo by name.
 * - Requires explicit admin selection, confirmation phrase, and backup metadata.
 */
export interface DemoRecordArchiveService {
  markAppointmentAsDemo(
    clinicId: string,
    appointmentId: string,
    isDemo: boolean
  ): Promise<void>;
  archiveSelectedDemoAppointments(input: {
    clinicId: string;
    appointmentIds: string[];
    confirmationPhrase: string;
    backupExported: boolean;
    reason: string;
  }): Promise<{ archivedCount: number; archiveIds: string[] }>;
  listArchivedRecords(clinicId: string): Promise<ArchivedRecordSnapshot[]>;
  restoreArchivedRecord(clinicId: string, archiveId: string): Promise<void>;
}

export type OcrFieldConfidence = 'high' | 'medium' | 'low' | 'missing';

export interface DoctorPhotoImportDraft {
  draftId?: string;
  clinicId: string;
  name: string;
  qualifications: string;
  specialty: string;
  weekdays: number[]; // 0=Sun .. 6=Sat
  visitingDates: string[];
  visitingHours?: string;
  chamberTimings: string[];
  consultationFee: string;
  maxCapacity?: string; // ONLY populated when explicitly printed
  additionalInfo: string;
  rawOcrText: string;
  averageConfidence: number; // 0..100
  sourceFileName: string;
  sourcePage?: number;
  extractionSource?: 'ocr' | 'pdf_text';
  importedAt: string;
}

export interface DoctorPhotoImportSaveResult {
  persisted: boolean;
  mode: 'phase1_local_preview' | 'firestore';
  clinicId: string;
  doctorId: string;
  message: string;
}

/**
 * Contract for saving a reviewed doctor imported via local OCR.
 * In Phase 1, persistent Firestore writes remain inactive (`persisted: false`);
 * Phase 2 will connect this interface to clinic-scoped backend storage.
 */
export interface DoctorPhotoImportService {
  saveImportedDoctorDraft(
    draft: DoctorPhotoImportDraft
  ): Promise<DoctorPhotoImportSaveResult>;
}


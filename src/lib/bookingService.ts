import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  resolveClinicCollectionPaths,
  type ClinicPathInput,
} from './clinicCollectionPaths';
import { CLINIC_INFO, INITIAL_DOCTORS, INITIAL_SCHEDULES } from './clinicData';
import {
  buildLockHash,
  buildLookupHash,
  buildVerifyHash,
  generateConfirmationId,
  generateSafeId,
  generateVerifyToken,
  normalizeBookingPrefix,
} from './crypto';
import {
  addDaysToDateStr,
  buildSlotId,
  getTodayIST,
  getWeekdayFromDateStr,
  isValidIndianPhone,
  normalizeIndianPhone,
} from './dateUtils';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  Appointment,
  BookingLookupReceipt,
  BookingResult,
  BookingSource,
  BookingStatus,
  BookingVerification,
  DailySlot,
  Doctor,
  Holiday,
  PatientPaymentMode,
  PatientPaymentStatus,
  ResolvedNextSession,
  Schedule,
  UpcomingDateRow,
} from '../types';

const MAX_SCAN_DAYS = 90;

/**
 * Merges live Firestore doctors & schedules with the canonical 9-doctor / 11-session catalog.
 * Zero admin setup required: existing Firestore records override defaults, and any not-yet-written
 * doctors or schedules remain immediately visible and bookable without manual syncing.
 */
export function mergeClinicDirectory(
  dbDoctors: Doctor[],
  dbSchedules: Schedule[]
): { doctors: Doctor[]; schedules: Schedule[] } {
  const doctorMap = new Map<string, Doctor>();
  for (const d of INITIAL_DOCTORS) {
    doctorMap.set(d.doctorId, { ...d });
  }
  for (const d of dbDoctors) {
    doctorMap.set(d.doctorId, d);
  }

  const scheduleMap = new Map<string, Schedule>();
  for (const s of INITIAL_SCHEDULES) {
    scheduleMap.set(s.sessionId, { ...s });
  }
  for (const s of dbSchedules) {
    scheduleMap.set(s.sessionId, s);
  }

  const doctors = Array.from(doctorMap.values()).sort(
    (a, b) => a.displayOrder - b.displayOrder
  );
  const schedules = Array.from(scheduleMap.values()).sort((a, b) =>
    a.startTime.localeCompare(b.startTime)
  );

  return { doctors, schedules };
}

export function getBlockedDatesSet(holidays: Holiday[], doctorId: string): Set<string> {
  const blocked = new Set<string>();
  for (const h of holidays) {
    if (h.scope === 'clinic' || (h.scope === 'doctor' && h.doctorId === doctorId)) {
      blocked.add(h.date);
    }
  }
  return blocked;
}

export function getEligibleDates(
  schedule: Schedule,
  holidays: Holiday[],
  startDate = getTodayIST(),
  maxDays = MAX_SCAN_DAYS
): string[] {
  const blocked = getBlockedDatesSet(holidays, schedule.doctorId);
  const weekdays = new Set(schedule.weekdays || []);
  const specialDates = new Set(schedule.specialDates || []);
  const dates: string[] = [];

  for (let offset = 0; offset < maxDays; offset++) {
    const candidate = addDaysToDateStr(startDate, offset);
    const weekday = getWeekdayFromDateStr(candidate);
    if (weekday === 0) continue; // Weekly holiday: Sunday
    if (blocked.has(candidate)) continue;
    if (weekdays.has(weekday) || specialDates.has(candidate)) {
      dates.push(candidate);
    }
  }
  return dates;
}

/**
 * Resolves the next upcoming bookable session date.
 * maxCapacity === 0 means open sequential booking with NO invented limit.
 * When maxCapacity > 0 is explicitly configured by the clinic owner, capacity is enforced.
 */
export function resolveNextAvailableSession(
  schedule: Schedule,
  slotsById: Record<string, DailySlot>,
  holidays: Holiday[],
  todayStr = getTodayIST()
): ResolvedNextSession {
  if (!schedule.isEnabled) {
    return {
      status: 'disabled',
      nextDate: null,
      maxCapacity: schedule.maxCapacity || 0,
      bookedCount: 0,
      lastSerial: 0,
      remaining: 0,
      skippedFullDates: [],
      messageBn: 'এই সেশনের বুকিং বর্তমানে বন্ধ আছে।',
      messageEn: 'Booking is currently closed for this session.',
    };
  }

  const eligibleDates = getEligibleDates(schedule, holidays, todayStr, MAX_SCAN_DAYS);
  const skippedFullDates: string[] = [];

  for (const dateStr of eligibleDates) {
    const slotId = buildSlotId(schedule.doctorId, schedule.sessionId, dateStr);
    const slot = slotsById[slotId];

    if (!slot) {
      const cap = schedule.maxCapacity || 0;
      return {
        status: 'available',
        nextDate: dateStr,
        maxCapacity: cap,
        bookedCount: 0,
        lastSerial: 0,
        remaining: cap > 0 ? cap : -1,
        skippedFullDates,
        messageBn: 'বুকিং চালু আছে',
        messageEn: 'Open for booking',
      };
    }

    if (!slot.isOpen) {
      skippedFullDates.push(dateStr);
      continue;
    }

    const activeCap = slot.maxCapacity > 0 ? slot.maxCapacity : 0;
    if (activeCap === 0 || slot.bookedCount < activeCap) {
      return {
        status: 'available',
        nextDate: dateStr,
        maxCapacity: activeCap,
        bookedCount: slot.bookedCount,
        lastSerial: slot.lastSerial,
        remaining: activeCap > 0 ? activeCap - slot.bookedCount : -1,
        skippedFullDates,
        messageBn: 'বুকিং চালু আছে',
        messageEn: 'Open for booking',
      };
    }

    skippedFullDates.push(dateStr);
  }

  return {
    status: 'no_dates',
    nextDate: null,
    maxCapacity: schedule.maxCapacity || 0,
    bookedCount: 0,
    lastSerial: 0,
    remaining: 0,
    skippedFullDates,
    messageBn: 'আগামী ৯০ দিনের মধ্যে কোনো উপলব্ধ তারিখ নেই।',
    messageEn: 'No open dates found within the next 90 days.',
  };
}

/**
 * Generates upcoming eligible dates dynamically from today (Asia/Kolkata).
 * Patients can freely choose ANY upcoming scheduled date — future dates are NOT locked
 * by earlier dates. Optional maxCapacity (> 0) is respected when configured by admin.
 */
export function getUpcomingSessionDatesView(
  schedule: Schedule,
  slotsById: Record<string, DailySlot>,
  holidays: Holiday[],
  count = 8,
  todayStr = getTodayIST()
): UpcomingDateRow[] {
  const eligibleDates = getEligibleDates(schedule, holidays, todayStr, MAX_SCAN_DAYS).slice(0, count);

  return eligibleDates.map((dateStr) => {
    const slotId = buildSlotId(schedule.doctorId, schedule.sessionId, dateStr);
    const slot = slotsById[slotId];

    if (!schedule.isEnabled) {
      return {
        date: dateStr,
        slotId,
        sessionId: schedule.sessionId,
        maxCapacity: schedule.maxCapacity || 0,
        bookedCount: slot?.bookedCount || 0,
        lastSerial: slot?.lastSerial || 0,
        remaining: 0,
        availability: 'closed',
      };
    }

    if (slot && !slot.isOpen) {
      return {
        date: dateStr,
        slotId,
        sessionId: schedule.sessionId,
        maxCapacity: slot.maxCapacity || schedule.maxCapacity || 0,
        bookedCount: slot.bookedCount || 0,
        lastSerial: slot.lastSerial || 0,
        remaining: 0,
        availability: 'closed',
      };
    }

    const activeCap = slot ? slot.maxCapacity : schedule.maxCapacity || 0;
    const booked = slot ? slot.bookedCount : 0;
    const lastSerial = slot ? slot.lastSerial : 0;

    if (activeCap > 0 && booked >= activeCap) {
      return {
        date: dateStr,
        slotId,
        sessionId: schedule.sessionId,
        maxCapacity: activeCap,
        bookedCount: booked,
        lastSerial,
        remaining: 0,
        availability: 'full',
      };
    }

    return {
      date: dateStr,
      slotId,
      sessionId: schedule.sessionId,
      maxCapacity: activeCap,
      bookedCount: booked,
      lastSerial,
      remaining: activeCap > 0 ? Math.max(0, activeCap - booked) : -1,
      availability: 'available',
    };
  });
}

export type ClinicBookingTarget = ClinicPathInput & {
  bookingPrefix?: string;
};

export interface BookAppointmentInput {
  clinic?: ClinicBookingTarget;
  doctor: Doctor;
  schedule: Schedule;
  patientName: string;
  patientPhone: string;
  bookingSource: BookingSource;
  holidays: Holiday[];
  selectedDate: string;
  notes?: string;
}

export interface BuildBookingPayloadsInput {
  clinic?: ClinicBookingTarget;
  appointmentId: string;
  confirmationId: string;
  patientName: string;
  patientPhone: string;
  doctor: Pick<Doctor, 'doctorId' | 'name' | 'specialty' | 'consultationFee' | 'showFeeToPatients'>;
  schedule: Pick<Schedule, 'sessionId' | 'label' | 'displayTime'>;
  selectedDate: string;
  slotId: string;
  activeCapacity: number;
  existingSlotExists: boolean;
  nextBooked: number;
  nextSerial: number;
  patientsAheadAtBooking: number;
  bookingSource: BookingSource;
  lookupHash: string;
  verifyHash: string;
  lockHash: string;
  notes?: string;
  timestamp?: unknown;
}

export interface BuiltBookingPayloads {
  paths: ReturnType<typeof resolveClinicCollectionPaths>;
  slotPayload: Record<string, unknown>;
  appointmentPayload: Record<string, unknown>;
  lookupPayload: Record<string, unknown>;
  verificationPayload: Record<string, unknown>;
  lockPayload: Record<string, unknown>;
}

/**
 * Pure builder for the 5 atomic booking documents.
 * - Legacy Suraksha (`isLegacyRoot === true` or `clinic` omitted): exact legacy field sets (NO extra `clinicId`).
 * - Tenant clinics (e.g. `suniti`): includes `clinicId` on ALL 5 docs and `confirmationId` + `serialNumber`
 *   on `booking_locks` to satisfy strict Phase 2 cross-link rules in `firestore.rules`.
 */
export function buildBookingDocumentPayloads(
  input: BuildBookingPayloadsInput
): BuiltBookingPayloads {
  const paths = resolveClinicCollectionPaths(input.clinic);
  const ts = input.timestamp ?? serverTimestamp();
  const isTenant = !paths.isLegacyRoot;
  const noteTrimmed = input.notes?.trim().slice(0, 300) || '';

  const slotPayload: Record<string, unknown> = input.existingSlotExists
    ? {
        bookedCount: input.nextBooked,
        lastSerial: input.nextSerial,
        updatedAt: ts,
      }
    : {
        ...(isTenant ? { clinicId: paths.clinicId } : {}),
        slotId: input.slotId,
        doctorId: input.doctor.doctorId,
        sessionId: input.schedule.sessionId,
        appointmentDate: input.selectedDate,
        maxCapacity: input.activeCapacity,
        bookedCount: 1,
        lastSerial: 1,
        isOpen: true,
        updatedAt: ts,
      };

  const appointmentPayload: Record<string, unknown> = {
    ...(isTenant ? { clinicId: paths.clinicId } : {}),
    appointmentId: input.appointmentId,
    confirmationId: input.confirmationId,
    patientName: input.patientName,
    patientPhone: input.patientPhone,
    doctorId: input.doctor.doctorId,
    doctorName: input.doctor.name,
    doctorSpecialty: input.doctor.specialty,
    sessionId: input.schedule.sessionId,
    sessionLabel: input.schedule.label,
    appointmentDate: input.selectedDate,
    appointmentTime: input.schedule.displayTime,
    serialNumber: input.nextSerial,
    patientsAheadAtBooking: input.patientsAheadAtBooking,
    bookingStatus: 'confirmed',
    bookingSource: input.bookingSource,
    lookupHash: input.lookupHash,
    lockHash: input.lockHash,
    verifyHash: input.verifyHash,
    createdAt: ts,
    updatedAt: ts,
  };
  if (noteTrimmed) {
    appointmentPayload.notes = noteTrimmed;
  }
  const doctorFee =
    typeof input.doctor.consultationFee === 'number' &&
    Number.isFinite(input.doctor.consultationFee) &&
    input.doctor.consultationFee > 0
      ? Math.min(100000, Math.round(input.doctor.consultationFee * 100) / 100)
      : 0;
  if (doctorFee > 0) {
    appointmentPayload.feeAmount = doctorFee;
    appointmentPayload.paymentStatus = 'unpaid';
  }

  const lookupPayload: Record<string, unknown> = {
    ...(isTenant ? { clinicId: paths.clinicId } : {}),
    appointmentId: input.appointmentId,
    confirmationId: input.confirmationId,
    patientName: input.patientName,
    doctorId: input.doctor.doctorId,
    doctorName: input.doctor.name,
    doctorSpecialty: input.doctor.specialty,
    sessionId: input.schedule.sessionId,
    sessionLabel: input.schedule.label,
    appointmentDate: input.selectedDate,
    appointmentTime: input.schedule.displayTime,
    serialNumber: input.nextSerial,
    patientsAheadAtBooking: input.patientsAheadAtBooking,
    bookingStatus: 'confirmed',
    createdAt: ts,
    updatedAt: ts,
  };

  // Strictly PII-free public QR verification document (NO patientName, NO patientPhone!)
  const verificationPayload: Record<string, unknown> = {
    ...(isTenant ? { clinicId: paths.clinicId } : {}),
    appointmentId: input.appointmentId,
    confirmationId: input.confirmationId,
    doctorId: input.doctor.doctorId,
    doctorName: input.doctor.name,
    doctorSpecialty: input.doctor.specialty,
    sessionId: input.schedule.sessionId,
    sessionLabel: input.schedule.label,
    appointmentDate: input.selectedDate,
    appointmentTime: input.schedule.displayTime,
    serialNumber: input.nextSerial,
    bookingStatus: 'confirmed',
    createdAt: ts,
    updatedAt: ts,
  };

  // Tenant lock explicitly carries clinicId, confirmationId, and serialNumber for 5-doc cross-link rules
  const lockPayload: Record<string, unknown> = {
    ...(isTenant
      ? {
          clinicId: paths.clinicId,
          confirmationId: input.confirmationId,
          serialNumber: input.nextSerial,
        }
      : {}),
    appointmentId: input.appointmentId,
    doctorId: input.doctor.doctorId,
    sessionId: input.schedule.sessionId,
    appointmentDate: input.selectedDate,
    createdAt: ts,
  };

  return {
    paths,
    slotPayload,
    appointmentPayload,
    lookupPayload,
    verificationPayload,
    lockPayload,
  };
}

export interface BookingError extends Error {
  code?:
    | 'INVALID_INPUT'
    | 'DUPLICATE'
    | 'FULL'
    | 'DISABLED'
    | 'NO_SLOTS'
    | 'PERMISSION'
    | 'UNKNOWN';
  messageBn?: string;
}

const BOOKING_ERROR_CODES = new Set<NonNullable<BookingError['code']>>([
  'INVALID_INPUT',
  'DUPLICATE',
  'FULL',
  'DISABLED',
  'NO_SLOTS',
  'PERMISSION',
  'UNKNOWN',
]);

function isBookingError(err: unknown): err is BookingError {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && BOOKING_ERROR_CODES.has(code as NonNullable<BookingError['code']>);
}

function createBookingError(
  code: NonNullable<BookingError['code']>,
  messageEn: string,
  messageBn: string
): BookingError {
  const err = new Error(messageEn) as BookingError;
  err.code = code;
  err.messageBn = messageBn;
  return err;
}

/**
 * Atomic booking transaction inside Firestore:
 * - Works out-of-the-box with ZERO admin initialization for the 9 canonical doctors / 11 sessions.
 * - Independent monotonic serial counter per doctor + session + date (never reused or decremented).
 * - Duplicate mobile number prevented atomically via write-once booking_locks doc.
 * - Optional maxCapacity (> 0) enforced cleanly when configured by the clinic owner.
 * - Writes PII-free booking_verifications doc for personal appointment QR code verification.
 */
export async function bookAppointmentAtomic(input: BookAppointmentInput): Promise<BookingResult> {
  const cleanName = input.patientName.trim();
  const phone10 = normalizeIndianPhone(input.patientPhone);

  if (cleanName.length < 2 || cleanName.length > 100) {
    throw createBookingError(
      'INVALID_INPUT',
      'Please enter the patient full name (2–100 characters).',
      'রোগীর পুরো নাম লিখুন (২–১০০ অক্ষর)।'
    );
  }

  if (!isValidIndianPhone(phone10)) {
    throw createBookingError(
      'INVALID_INPUT',
      'Please enter a valid 10-digit Indian mobile number.',
      'সঠিক ১০ ডিজিটের ভারতীয় মোবাইল নম্বর লিখুন।'
    );
  }

  if (!input.doctor.isActive) {
    throw createBookingError(
      'DISABLED',
      'This doctor is currently unavailable for booking.',
      'এই ডাক্তারের বুকিং বর্তমানে বন্ধ রয়েছে।'
    );
  }

  const eligibleDates = getEligibleDates(input.schedule, input.holidays, getTodayIST(), MAX_SCAN_DAYS);
  if (!eligibleDates.includes(input.selectedDate)) {
    throw createBookingError(
      'NO_SLOTS',
      'Selected date is not an open chamber date for this doctor.',
      'নির্বাচিত তারিখটি এই ডাক্তারের জন্য উপলব্ধ চেম্বার তারিখ নয়।'
    );
  }

  const paths = resolveClinicCollectionPaths(input.clinic);
  const clinicPrefix =
    !paths.isLegacyRoot &&
    input.clinic &&
    typeof input.clinic === 'object' &&
    'bookingPrefix' in input.clinic &&
    input.clinic.bookingPrefix
      ? normalizeBookingPrefix(input.clinic.bookingPrefix)
      : 'SRK';
  const hashScopeClinicId = paths.isLegacyRoot ? undefined : paths.clinicId;

  // Check Firestore for an optional admin override on this schedule; if absent, use canonical default cleanly.
  let liveSchedule: Schedule = input.schedule;
  try {
    const schedSnap = await getDoc(doc(db, paths.schedules, input.schedule.sessionId));
    if (schedSnap.exists()) {
      liveSchedule = schedSnap.data() as Schedule;
    }
  } catch (err) {
    // Only fail on real permission/offline errors — never silently fake success
    handleFirestoreError(err, OperationType.GET, `${paths.schedules}/${input.schedule.sessionId}`);
  }

  if (!liveSchedule.isEnabled) {
    throw createBookingError(
      'DISABLED',
      'Booking is currently closed for this session.',
      'এই সেশনের বুকিং বর্তমানে বন্ধ আছে।'
    );
  }

  const liveEligibleDates = getEligibleDates(liveSchedule, input.holidays, getTodayIST(), MAX_SCAN_DAYS);
  if (!liveEligibleDates.includes(input.selectedDate)) {
    throw createBookingError(
      'NO_SLOTS',
      'This chamber schedule was updated. Please reload and choose an available date.',
      'এই ডাক্তারের সময়সূচি পরিবর্তিত হয়েছে। অনুগ্রহ করে পেজটি রিফ্রেশ করে নতুন তারিখ নির্বাচন করুন।'
    );
  }

  const appointmentId = generateSafeId('apt');
  const noteTrimmed = input.notes?.trim().slice(0, 300) || '';
  const chosenDate = input.selectedDate;
  const slotId = buildSlotId(input.doctor.doctorId, liveSchedule.sessionId, chosenDate);
  const confirmationId = generateConfirmationId(chosenDate, clinicPrefix);
  const verifyToken = generateVerifyToken();

  const [lookupHash, lockHash, verifyHash] = await Promise.all([
    buildLookupHash(confirmationId, phone10, hashScopeClinicId),
    buildLockHash(input.doctor.doctorId, liveSchedule.sessionId, chosenDate, phone10, hashScopeClinicId),
    buildVerifyHash(verifyToken, hashScopeClinicId),
  ]);

  try {
    return await runTransaction(db, async (tx) => {
      const slotRef = doc(db, paths.dailySlots, slotId);
      const slotSnap = await tx.get(slotRef);

      let existingSlot: DailySlot | null = null;
      if (slotSnap.exists()) {
        existingSlot = slotSnap.data() as DailySlot;
        if (!existingSlot.isOpen) {
          throw createBookingError(
            'DISABLED',
            'Booking for this chamber date has been closed by the clinic.',
            'ক্লিনিক এই তারিখের বুকিং বন্ধ রেখেছে।'
          );
        }
      }

      const activeCapacity = existingSlot
        ? existingSlot.maxCapacity
        : liveSchedule.maxCapacity || 0;
      const currentBooked = existingSlot ? existingSlot.bookedCount : 0;
      const currentLastSerial = existingSlot ? existingSlot.lastSerial : 0;

      if (activeCapacity > 0 && currentBooked >= activeCapacity) {
        throw createBookingError(
          'FULL',
          'This session has reached its maximum booking limit. Please choose another upcoming date.',
          'এই তারিখের বুকিং পূর্ণ হয়ে গেছে। অনুগ্রহ করে পরবর্তী কোনো তারিখ নির্বাচন করুন।'
        );
      }

      const nextBooked = currentBooked + 1;
      const nextSerial = currentLastSerial + 1;

      const appointmentRef = doc(db, paths.appointments, appointmentId);
      const lookupRef = doc(db, paths.bookingLookups, lookupHash);
      const verificationRef = doc(db, paths.bookingVerifications, verifyHash);
      const lockRef = doc(db, paths.bookingLocks, lockHash);

      const built = buildBookingDocumentPayloads({
        clinic: input.clinic,
        appointmentId,
        confirmationId,
        patientName: cleanName,
        patientPhone: phone10,
        doctor: input.doctor,
        schedule: liveSchedule,
        selectedDate: chosenDate,
        slotId,
        activeCapacity,
        existingSlotExists: Boolean(existingSlot),
        nextBooked,
        nextSerial,
        patientsAheadAtBooking: currentBooked,
        bookingSource: input.bookingSource,
        lookupHash,
        verifyHash,
        lockHash,
        notes: noteTrimmed,
      });

      if (!existingSlot) {
        tx.set(slotRef, built.slotPayload);
      } else {
        tx.update(slotRef, built.slotPayload);
      }

      tx.set(appointmentRef, built.appointmentPayload);
      tx.set(lookupRef, built.lookupPayload);
      tx.set(verificationRef, built.verificationPayload);
      tx.set(lockRef, built.lockPayload);

      return {
        appointmentId,
        confirmationId,
        patientName: cleanName,
        doctorId: input.doctor.doctorId,
        doctorName: input.doctor.name,
        doctorNameBn: input.doctor.nameBn,
        doctorSpecialty: input.doctor.specialty,
        doctorSpecialtyBn: input.doctor.specialtyBn,
        sessionId: liveSchedule.sessionId,
        sessionLabel: liveSchedule.label,
        sessionLabelBn: liveSchedule.labelBn,
        appointmentDate: chosenDate,
        appointmentTime: liveSchedule.displayTime,
        appointmentTimeBn: liveSchedule.displayTimeBn,
        serialNumber: nextSerial,
        patientsAheadAtBooking: currentBooked,
        bookingStatus: 'confirmed',
        bookingSource: input.bookingSource,
        verifyToken,
        ...(typeof input.doctor.consultationFee === 'number' &&
        Number.isFinite(input.doctor.consultationFee) &&
        input.doctor.consultationFee > 0
          ? {
              feeAmount: Math.min(100000, Math.round(input.doctor.consultationFee * 100) / 100),
              showFeeToPatients: Boolean(input.doctor.showFeeToPatients),
            }
          : {}),
      };
    });
  } catch (err) {
    if (isBookingError(err)) throw err;

    const rawCode =
      err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code.replace(/^firestore\//, '').toLowerCase()
        : '';
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    if (rawCode === 'already-exists' || lower.includes('already exists')) {
      throw createBookingError(
        'DUPLICATE',
        `A booking already exists with mobile number ${phone10} for ${input.doctor.name} (${liveSchedule.label}) on ${chosenDate}.`,
        `${phone10} নম্বর দিয়ে ${chosenDate} তারিখে এই ডাক্তার ও সেশনে ইতিমধ্যেই একটি বুকিং রয়েছে।`
      );
    }
    if (rawCode === 'permission-denied' || lower.includes('permission') || lower.includes('insufficient')) {
      const targetClinicId = paths.isLegacyRoot ? 'suraksha' : paths.clinicId;
      let govDetail = '';
      if (!paths.isLegacyRoot && auth.currentUser) {
        try {
          const govSnap = await getDoc(doc(db, 'clinics', paths.clinicId));
          if (!govSnap.exists()) {
            govDetail = ` [clinics/${paths.clinicId}: MISSING]`;
          } else {
            const g = govSnap.data() as { status?: unknown; bookingPrefix?: unknown };
            govDetail = ` [clinics/${paths.clinicId}: status=${String(g.status ?? 'missing')}, prefix=${String(g.bookingPrefix ?? 'missing')}, expectedPrefix=${clinicPrefix}]`;
          }
        } catch {
          govDetail = ` [clinics/${paths.clinicId}: unreadable]`;
        }
      }
      const diag = ` [clinic=${targetClinicId}, src=${input.bookingSource}, date=${chosenDate}, sess=${liveSchedule.sessionId}, code=${rawCode || 'unknown'}]${govDetail}`;
      if (input.bookingSource === 'walk-in') {
        throw createBookingError(
          'PERMISSION',
          `Walk-in booking denied (permission-denied). Your signed-in account is not assigned as Owner/Admin for "${targetClinicId}" in Firestore. Open /master → ${targetClinicId} → Assign Me, then retry.${diag}`,
          `ওয়াক-ইন বুকিংয়ে অনুমতি নেই (permission-denied)। আপনার অ্যাকাউন্ট "${targetClinicId}" ক্লিনিকের Owner/Admin হিসেবে যুক্ত নেই। /master পেজে গিয়ে "${targetClinicId}" → Assign Me করে আবার চেষ্টা করুন।${diag}`
        );
      }
      const clinicHint = paths.isLegacyRoot
        ? ' (Check that the doctor schedule is Open and no duplicate booking exists for this mobile number.)'
        : ` (Check in /master that "${paths.clinicId}" has status=active, bookingPrefix="${clinicPrefix}", and this doctor's schedule is Open.)`;
      const clinicHintBn = paths.isLegacyRoot
        ? ' (ডাক্তারের সেশন Open আছে কিনা এবং একই মোবাইল নম্বরে আগে বুকিং হয়েছে কিনা যাচাই করুন।)'
        : ` (/master পেজে "${paths.clinicId}" ক্লিনিকের status=active, bookingPrefix="${clinicPrefix}" এবং ডাক্তারের সেশন Open আছে কিনা যাচাই করুন।)`;
      throw createBookingError(
        'PERMISSION',
        `Could not save booking. Either a booking already exists with mobile ${phone10} on ${chosenDate}, or clinic booking settings prevented saving.${clinicHint}${diag}`,
        `বুকিং সংরক্ষণ করা যায়নি। ${phone10} নম্বরে ${chosenDate} তারিখে ইতিমধ্যেই বুকিং থাকতে পারে, অথবা ক্লিনিকের বুকিং সেটিংসে সমস্যা আছে।${clinicHintBn}${diag}`
      );
    }

    handleFirestoreError(err, OperationType.WRITE, paths.appointments);
  }
}

export async function lookupBookingByCredentials(
  confirmationId: string,
  rawPhone: string,
  clinic?: ClinicBookingTarget
): Promise<BookingLookupReceipt | null> {
  const paths = resolveClinicCollectionPaths(clinic);
  const expectedPrefix =
    !paths.isLegacyRoot &&
    clinic &&
    typeof clinic === 'object' &&
    'bookingPrefix' in clinic &&
    clinic.bookingPrefix
      ? normalizeBookingPrefix(clinic.bookingPrefix)
      : 'SRK';
  const cleanId = confirmationId.trim().toUpperCase();
  const phone10 = normalizeIndianPhone(rawPhone);

  const idPattern = new RegExp(`^${expectedPrefix}-\\d{6}-[A-Z0-9]{6}$`);
  if (!idPattern.test(cleanId)) {
    throw createBookingError(
      'INVALID_INPUT',
      `Confirmation ID format should be like ${expectedPrefix}-261228-ABC123.`,
      `সঠিক কনফার্মেশন আইডি লিখুন (যেমন: ${expectedPrefix}-261228-ABC123)।`
    );
  }
  if (!isValidIndianPhone(phone10)) {
    throw createBookingError(
      'INVALID_INPUT',
      'Enter the 10-digit mobile number used during booking.',
      'বুকিংয়ের সময় ব্যবহৃত ১০ ডিজিটের মোবাইল নম্বর লিখুন।'
    );
  }

  const hash = await buildLookupHash(
    cleanId,
    phone10,
    paths.isLegacyRoot ? undefined : paths.clinicId
  );
  try {
    const snap = await getDoc(doc(db, paths.bookingLookups, hash));
    if (!snap.exists()) return null;
    return snap.data() as BookingLookupReceipt;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${paths.bookingLookups}/${hash}`);
  }
}

export async function lookupVerificationByToken(
  rawToken: string,
  clinic?: ClinicBookingTarget
): Promise<BookingVerification | null> {
  const paths = resolveClinicCollectionPaths(clinic);
  const cleanToken = rawToken.trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(cleanToken)) {
    return null;
  }
  const verifyHash = await buildVerifyHash(
    cleanToken,
    paths.isLegacyRoot ? undefined : paths.clinicId
  );
  try {
    const snap = await getDoc(doc(db, paths.bookingVerifications, verifyHash));
    if (!snap.exists()) return null;
    return snap.data() as BookingVerification;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `${paths.bookingVerifications}/${verifyHash}`);
  }
}

export async function writeAuditLog(
  actorUid: string,
  actorEmail: string | null | undefined,
  action: string,
  targetType: string,
  targetId: string,
  summary: string,
  clinic?: ClinicBookingTarget
): Promise<void> {
  const paths = resolveClinicCollectionPaths(clinic);
  const logId = generateSafeId('log');
  try {
    await setDoc(doc(db, paths.auditLogs, logId), {
      ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
      logId,
      actorUid,
      actorEmail: actorEmail || '',
      action: action.slice(0, 80),
      targetType: targetType.slice(0, 60),
      targetId: targetId.slice(0, 180),
      summary: summary.slice(0, 360),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Audit log write failed:', err);
  }
}

export async function updateAppointmentStatusAtomic(
  appointment: Appointment,
  nextStatus: BookingStatus,
  notes: string,
  actorUid: string,
  actorEmail: string | null | undefined,
  clinic?: ClinicBookingTarget
): Promise<void> {
  const paths = resolveClinicCollectionPaths(clinic);
  const batch = writeBatch(db);
  const aptRef = doc(db, paths.appointments, appointment.appointmentId);
  const lookupRef = doc(db, paths.bookingLookups, appointment.lookupHash);
  const logId = generateSafeId('log');
  const logRef = doc(db, paths.auditLogs, logId);

  batch.update(aptRef, {
    bookingStatus: nextStatus,
    notes: notes.trim().slice(0, 300),
    updatedAt: serverTimestamp(),
  });

  batch.update(lookupRef, {
    bookingStatus: nextStatus,
    updatedAt: serverTimestamp(),
  });

  if (appointment.verifyHash) {
    batch.update(doc(db, paths.bookingVerifications, appointment.verifyHash), {
      bookingStatus: nextStatus,
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(logRef, {
    ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
    logId,
    actorUid,
    actorEmail: actorEmail || '',
    action: nextStatus === 'cancelled' ? 'CANCEL_APPOINTMENT' : 'UPDATE_APPOINTMENT_STATUS',
    targetType: 'appointment',
    targetId: appointment.appointmentId,
    summary: `Serial #${appointment.serialNumber} (${appointment.confirmationId}) changed from ${appointment.bookingStatus} to ${nextStatus}.${notes.trim() ? ` Reason: ${notes.trim()}` : ''}`.slice(0, 360),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${paths.appointments}/${appointment.appointmentId}`);
  }
}

export interface UpdateAppointmentPaymentInput {
  paymentStatus: PatientPaymentStatus;
  paymentMode?: PatientPaymentMode;
  feeAmount: number;
  markArrivedIfConfirmed?: boolean;
}

/**
 * Reception fee collection update: records paid/unpaid/waived status, editable fee amount,
 * payment mode (cash/upi/card), server paidAt timestamp, and collector UID.
 * Optionally checks in a confirmed patient to `arrived` in the same atomic batch.
 */
export async function updateAppointmentPaymentAtomic(
  appointment: Appointment,
  input: UpdateAppointmentPaymentInput,
  actorUid: string,
  actorEmail: string | null | undefined,
  clinic?: ClinicBookingTarget
): Promise<void> {
  const paths = resolveClinicCollectionPaths(clinic);
  const safeAmount = Number.isFinite(input.feeAmount)
    ? Math.max(0, Math.min(100000, Math.round(input.feeAmount * 100) / 100))
    : 0;

  const batch = writeBatch(db);
  const aptRef = doc(db, paths.appointments, appointment.appointmentId);
  const shouldMarkArrived =
    Boolean(input.markArrivedIfConfirmed) &&
    input.paymentStatus === 'paid' &&
    appointment.bookingStatus === 'confirmed';

  const aptPatch: Record<string, unknown> = {
    feeAmount: safeAmount,
    paymentStatus: input.paymentStatus,
    updatedAt: serverTimestamp(),
  };

  if (input.paymentStatus === 'paid') {
    aptPatch.paymentMode = input.paymentMode || 'cash';
    aptPatch.paidAt = serverTimestamp();
    aptPatch.collectedByUid = actorUid;
  } else {
    aptPatch.paidAt = null;
    aptPatch.collectedByUid = '';
    if (input.paymentMode) {
      aptPatch.paymentMode = input.paymentMode;
    }
  }

  if (shouldMarkArrived) {
    aptPatch.bookingStatus = 'arrived';
  }

  batch.update(aptRef, aptPatch);

  if (shouldMarkArrived) {
    batch.update(doc(db, paths.bookingLookups, appointment.lookupHash), {
      bookingStatus: 'arrived',
      updatedAt: serverTimestamp(),
    });
    if (appointment.verifyHash) {
      batch.update(doc(db, paths.bookingVerifications, appointment.verifyHash), {
        bookingStatus: 'arrived',
        updatedAt: serverTimestamp(),
      });
    }
  }

  const logId = generateSafeId('log');
  const modeNote =
    input.paymentStatus === 'paid' ? ` via ${(input.paymentMode || 'cash').toUpperCase()}` : '';
  const arrivedNote = shouldMarkArrived ? ' (auto-marked Arrived)' : '';
  batch.set(doc(db, paths.auditLogs, logId), {
    ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
    logId,
    actorUid,
    actorEmail: actorEmail || '',
    action: input.paymentStatus === 'paid' ? 'COLLECT_FEE' : 'UPDATE_PAYMENT_STATUS',
    targetType: 'appointment',
    targetId: appointment.appointmentId,
    summary: `Serial #${appointment.serialNumber} (${appointment.patientName}): payment ${input.paymentStatus.toUpperCase()} INR ${safeAmount}${modeNote}${arrivedNote}.`.slice(
      0,
      360
    ),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `${paths.appointments}/${appointment.appointmentId}`);
  }
}

/**
 * Atomically deletes a single booking record (appointment, lookup receipt, verification record,
 * and duplicate-prevention lock) and writes an immutable audit log entry.
 * Does NOT decrement `daily_slots` or `booking_counters` so serial numbers stay unique & monotonic.
 */
export async function deleteAppointmentAtomic(
  appointment: Appointment,
  reason: string,
  actorUid: string,
  actorEmail: string | null | undefined,
  clinic?: ClinicBookingTarget
): Promise<void> {
  const paths = resolveClinicCollectionPaths(clinic);
  const batch = writeBatch(db);
  batch.delete(doc(db, paths.appointments, appointment.appointmentId));
  if (appointment.lookupHash) {
    batch.delete(doc(db, paths.bookingLookups, appointment.lookupHash));
  }
  if (appointment.verifyHash) {
    batch.delete(doc(db, paths.bookingVerifications, appointment.verifyHash));
  }
  if (appointment.lockHash) {
    batch.delete(doc(db, paths.bookingLocks, appointment.lockHash));
  }

  const logId = generateSafeId('log');
  const trimmedReason = reason.trim().slice(0, 200);
  batch.set(doc(db, paths.auditLogs, logId), {
    ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
    logId,
    actorUid,
    actorEmail: actorEmail || '',
    action: 'DELETE_APPOINTMENT',
    targetType: 'appointment',
    targetId: appointment.appointmentId,
    summary: `Deleted Serial #${appointment.serialNumber} (${appointment.confirmationId}) — ${appointment.patientName}, ${appointment.doctorName}, ${appointment.appointmentDate}.${trimmedReason ? ` Reason: ${trimmedReason}` : ''}`.slice(0, 360),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${paths.appointments}/${appointment.appointmentId}`);
  }
}

/**
 * Optional idempotent helper called once by admin if they want all 9 doctor docs and 11 schedule
 * docs persisted explicitly in Firestore for custom editing. Never overwrites existing records.
 */
export async function initializeClinicDirectory(
  actorUid: string,
  actorEmail: string | null | undefined
): Promise<{ addedDoctors: number; addedSchedules: number }> {
  const [existingDoctorsSnap, existingSchedulesSnap, settingsSnap] = await Promise.all([
    getDocs(collection(db, 'doctors')),
    getDocs(collection(db, 'schedules')),
    getDoc(doc(db, 'clinic_settings', 'main')),
  ]);

  const existingDoctorIds = new Set(existingDoctorsSnap.docs.map((d) => d.id));
  const existingScheduleIds = new Set(existingSchedulesSnap.docs.map((d) => d.id));

  const batch = writeBatch(db);
  let addedDoctors = 0;
  let addedSchedules = 0;

  for (const doctor of INITIAL_DOCTORS) {
    if (!existingDoctorIds.has(doctor.doctorId)) {
      batch.set(doc(db, 'doctors', doctor.doctorId), {
        ...doctor,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      addedDoctors++;
    }
  }

  for (const sched of INITIAL_SCHEDULES) {
    if (!existingScheduleIds.has(sched.sessionId)) {
      batch.set(doc(db, 'schedules', sched.sessionId), {
        ...sched,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      addedSchedules++;
    }
  }

  if (!settingsSnap.exists()) {
    batch.set(doc(db, 'clinic_settings', 'main'), {
      ...CLINIC_INFO,
      publicBookingUrl: window.location.origin,
      initialized: true,
      updatedAt: serverTimestamp(),
    });
  }

  if (addedDoctors === 0 && addedSchedules === 0 && settingsSnap.exists()) {
    return { addedDoctors: 0, addedSchedules: 0 };
  }

  const logId = generateSafeId('log');
  batch.set(doc(db, 'audit_logs', logId), {
    logId,
    actorUid,
    actorEmail: actorEmail || '',
    action: 'SYNC_CLINIC_DIRECTORY',
    targetType: 'clinic_settings',
    targetId: 'main',
    summary: `Idempotent sync added ${addedDoctors} doctor(s) and ${addedSchedules} session(s) without overwriting existing records.`,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { addedDoctors, addedSchedules };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'doctors');
  }
}

export interface SaveScheduleInput {
  clinic?: ClinicBookingTarget;
  sessionId: string;
  doctorId: string;
  label: string;
  labelBn: string;
  sessionType: Schedule['sessionType'];
  weekdays: number[];
  startTime: string;
  endTime: string;
  displayTime: string;
  displayTimeBn: string;
  maxCapacity: number; // 0 = no limit configured
  isEnabled: boolean;
  actorUid: string;
  actorEmail: string | null | undefined;
}

/**
 * Saves optional schedule edits (Open/Closed or optional maxCapacity) to Firestore
 * and syncs future daily_slots while preserving bookedCount and lastSerial.
 * Strictly isolated per clinic (`schedules` for legacy Suraksha, `clinics/{clinicId}/schedules` for tenants).
 */
export async function saveScheduleAndSyncFutureSlots(
  input: SaveScheduleInput
): Promise<{ syncedSlots: number }> {
  const paths = resolveClinicCollectionPaths(input.clinic);
  const isTenant = !paths.isLegacyRoot;
  const cleanCapacity = Math.max(0, Math.min(1000, Math.floor(input.maxCapacity)));
  const cleanWeekdays = Array.from(new Set(input.weekdays.filter((d) => d >= 1 && d <= 6))).sort(
    (a, b) => a - b
  );
  if (cleanWeekdays.length === 0) {
    throw new Error('Select at least one chamber weekday (Monday – Saturday).');
  }

  const batch = writeBatch(db);
  const schedRef = doc(db, paths.schedules, input.sessionId);
  const existingSchedSnap = await getDoc(schedRef);

  const scheduleDocPayload: Record<string, unknown> = {
    ...(isTenant ? { clinicId: paths.clinicId } : {}),
    sessionId: input.sessionId,
    doctorId: input.doctorId,
    label: input.label.trim().slice(0, 100),
    labelBn: (input.labelBn.trim() || input.label.trim()).slice(0, 120),
    sessionType: input.sessionType,
    weekdays: cleanWeekdays,
    startTime: input.startTime,
    endTime: input.endTime,
    displayTime: input.displayTime.trim().slice(0, 80),
    displayTimeBn: (input.displayTimeBn.trim() || input.displayTime.trim()).slice(0, 100),
    maxCapacity: cleanCapacity,
    isEnabled: input.isEnabled,
    specialDates: existingSchedSnap.exists()
      ? (existingSchedSnap.data() as Schedule).specialDates || []
      : [],
    updatedAt: serverTimestamp(),
  };

  if (existingSchedSnap.exists()) {
    batch.update(schedRef, scheduleDocPayload);
  } else {
    batch.set(schedRef, {
      ...scheduleDocPayload,
      createdAt: serverTimestamp(),
    });
  }

  const todayStr = getTodayIST();
  const slotsSnap = await getDocs(collection(db, paths.dailySlots));
  let syncedSlots = 0;

  for (const sDoc of slotsSnap.docs) {
    const slot = sDoc.data() as DailySlot;
    if (
      slot.doctorId === input.doctorId &&
      slot.sessionId === input.sessionId &&
      slot.appointmentDate >= todayStr
    ) {
      const safeCap = cleanCapacity === 0 ? 0 : Math.max(cleanCapacity, slot.bookedCount);
      batch.update(doc(db, paths.dailySlots, slot.slotId), {
        maxCapacity: safeCap,
        isOpen: input.isEnabled,
        updatedAt: serverTimestamp(),
      });
      syncedSlots++;
    }
  }

  const logId = generateSafeId('log');
  batch.set(doc(db, paths.auditLogs, logId), {
    ...(isTenant ? { clinicId: paths.clinicId } : {}),
    logId,
    actorUid: input.actorUid,
    actorEmail: input.actorEmail || '',
    action: 'UPDATE_SCHEDULE',
    targetType: 'schedule',
    targetId: input.sessionId,
    summary: `Saved ${String(scheduleDocPayload.label)}: maxCapacity=${cleanCapacity === 0 ? 'unlimited' : cleanCapacity}, open=${input.isEnabled}. Synced ${syncedSlots} future slot(s).`,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { syncedSlots };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `${paths.schedules}/${input.sessionId}`);
  }
}

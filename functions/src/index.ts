import * as crypto from 'crypto';
import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

admin.initializeApp();

const DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || 'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe';
const db = admin.firestore();
if (DATABASE_ID && DATABASE_ID !== '(default)') {
  db.settings({ databaseId: DATABASE_ID });
}

interface CanonicalSchedule {
  doctorId: string;
  doctorName: string;
  doctorSpecialty: string;
  label: string;
  weekdays: number[];
  displayTime: string;
}

const CANONICAL_SESSIONS: Record<string, CanonicalSchedule> = {
  'sess-kalyan-mon-fri': {
    doctorId: 'doc-kalyan-chatterjee',
    doctorName: 'Prof. (Dr.) Kalyan Chatterjee',
    doctorSpecialty: 'Physician',
    label: 'Mon & Fri Chamber',
    weekdays: [1, 5],
    displayTime: '1:30 PM – 3:00 PM',
  },
  'sess-mainak-sat': {
    doctorId: 'doc-mainak-sarkar',
    doctorName: 'Dr. Mainak Sarkar',
    doctorSpecialty: 'Endocrinologist',
    label: 'Saturday Evening',
    weekdays: [6],
    displayTime: '5:30 PM',
  },
  'sess-anirban-mon': {
    doctorId: 'doc-anirban-mukherjee',
    doctorName: 'Dr. Anirban Mukherjee',
    doctorSpecialty: 'Dermatologist',
    label: 'Monday Night',
    weekdays: [1],
    displayTime: '8:00 PM',
  },
  'sess-anirban-fri': {
    doctorId: 'doc-anirban-mukherjee',
    doctorName: 'Dr. Anirban Mukherjee',
    doctorSpecialty: 'Dermatologist',
    label: 'Friday Evening',
    weekdays: [5],
    displayTime: '7:00 PM',
  },
  'sess-sayantan-morning': {
    doctorId: 'doc-sayantan-roy',
    doctorName: 'Dr. Sayantan Roy',
    doctorSpecialty: 'General Physician',
    label: 'Morning Session',
    weekdays: [1, 2, 3, 4, 5, 6],
    displayTime: '10:00 AM',
  },
  'sess-sayantan-evening': {
    doctorId: 'doc-sayantan-roy',
    doctorName: 'Dr. Sayantan Roy',
    doctorSpecialty: 'General Physician',
    label: 'Evening Session',
    weekdays: [1, 2, 3, 4, 5, 6],
    displayTime: '5:30 PM',
  },
  'sess-himadri-sat': {
    doctorId: 'doc-himadri-bagchi',
    doctorName: 'Dr. Himadri Sekhar Bagchi',
    doctorSpecialty: 'Neuropsychiatrist',
    label: 'Saturday Evening',
    weekdays: [6],
    displayTime: '7:00 PM',
  },
  'sess-avijit-thu-sat': {
    doctorId: 'doc-avijit-banerjee',
    doctorName: 'Dr. Avijit Banerjee',
    doctorSpecialty: 'Chest Specialist',
    label: 'Thu & Sat Evening',
    weekdays: [4, 6],
    displayTime: '7:30 PM',
  },
  'sess-abhisek-mon-wed-sat': {
    doctorId: 'doc-abhisek-biswas',
    doctorName: 'Dr. Abhisek Biswas',
    doctorSpecialty: 'Child Specialist / Pediatrician',
    label: 'Mon, Wed & Sat Afternoon',
    weekdays: [1, 3, 6],
    displayTime: '2:00 PM',
  },
  'sess-snehshish-thu': {
    doctorId: 'doc-snehshish-roy',
    doctorName: 'Dr. Snehshish Roy',
    doctorSpecialty: 'Orthopaedic Surgeon',
    label: 'Thursday Afternoon',
    weekdays: [4],
    displayTime: '2:30 PM',
  },
  'sess-kunal-wed': {
    doctorId: 'doc-kunal-halder',
    doctorName: 'Dr. Kunal Halder',
    doctorSpecialty: 'Nephrologist',
    label: 'Wednesday Evening',
    weekdays: [3],
    displayTime: '5:30 PM',
  },
};

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizePhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

function formatDateInIST(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function generateConfirmationId(dateStr: string): string {
  const compact = dateStr.replace(/-/g, '').slice(2);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `SRK-${compact}-${suffix}`;
}

export const createAppointment = onCall({ cors: true }, async (request) => {
  const { doctorId, sessionId, selectedDate, patientName, patientPhone, bookingSource } =
    request.data || {};

  const cleanName = String(patientName || '').trim();
  const phone10 = normalizePhone(patientPhone);
  const cleanDoctorId = String(doctorId || '').trim();
  const cleanSessionId = String(sessionId || '').trim();
  const chosenDate = String(selectedDate || '').trim();

  if (cleanName.length < 2 || cleanName.length > 100) {
    throw new HttpsError('invalid-argument', 'Patient full name must be between 2 and 100 characters.');
  }
  if (!/^[6-9]\d{9}$/.test(phone10)) {
    throw new HttpsError('invalid-argument', 'Please enter a valid 10-digit Indian mobile number.');
  }
  if (!cleanDoctorId || !cleanSessionId || !/^\d{4}-\d{2}-\d{2}$/.test(chosenDate)) {
    throw new HttpsError('invalid-argument', 'Doctor, session, and valid chamber date are required.');
  }

  const todayStr = formatDateInIST(new Date());
  if (chosenDate < todayStr || getWeekday(chosenDate) === 0) {
    throw new HttpsError('failed-precondition', 'Selected date is closed or in the past.');
  }

  let source: 'online' | 'walk-in' = 'online';
  if (bookingSource === 'walk-in') {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Admin login required for walk-in bookings.');
    }
    const adminDoc = await db.doc(`admins/${request.auth.uid}`).get();
    const configuredOwnerEmail = (process.env.ADMIN_EMAIL || '').trim();
    const isVerifiedOwner =
      configuredOwnerEmail.length > 0 &&
      request.auth.token.email === configuredOwnerEmail &&
      request.auth.token.email_verified === true;
    if (!adminDoc.exists && !isVerifiedOwner) {
      throw new HttpsError('permission-denied', 'Only authorized admin may register walk-in bookings.');
    }
    source = 'walk-in';
  }

  return await db.runTransaction(async (tx) => {
    const doctorRef = db.doc(`doctors/${cleanDoctorId}`);
    const scheduleRef = db.doc(`schedules/${cleanSessionId}`);
    const clinicHolidayRef = db.doc(`holidays/${chosenDate}__clinic`);
    const doctorHolidayRef = db.doc(`holidays/${chosenDate}__${cleanDoctorId}`);
    const slotId = `${cleanDoctorId}__${cleanSessionId}__${chosenDate}`;
    const slotRef = db.doc(`daily_slots/${slotId}`);
    const lockHash = sha256Hex(`lock:${cleanDoctorId}:${cleanSessionId}:${chosenDate}:${phone10}`);
    const lockRef = db.doc(`booking_locks/${lockHash}`);

    const [doctorSnap, scheduleSnap, cHoliday, dHoliday, slotSnap, existingLock] =
      await Promise.all([
        tx.get(doctorRef),
        tx.get(scheduleRef),
        tx.get(clinicHolidayRef),
        tx.get(doctorHolidayRef),
        tx.get(slotRef),
        tx.get(lockRef),
      ]);

    if (cHoliday.exists || dHoliday.exists) {
      throw new HttpsError('failed-precondition', 'Selected date is a declared holiday.');
    }
    if (existingLock.exists) {
      throw new HttpsError(
        'already-exists',
        'A booking already exists with this mobile number for this doctor, date, and session.'
      );
    }

    const fallback = CANONICAL_SESSIONS[cleanSessionId];
    if (!scheduleSnap.exists && (!fallback || fallback.doctorId !== cleanDoctorId)) {
      throw new HttpsError('not-found', 'Selected doctor session was not found.');
    }

    const schedData = scheduleSnap.exists ? scheduleSnap.data()! : null;
    if (schedData && schedData.isEnabled === false) {
      throw new HttpsError('failed-precondition', 'Booking is currently closed for this session.');
    }

    const weekdays: number[] = schedData?.weekdays || fallback.weekdays;
    const specialDates: string[] = schedData?.specialDates || [];
    const weekday = getWeekday(chosenDate);
    if (!weekdays.includes(weekday) && !specialDates.includes(chosenDate)) {
      throw new HttpsError('failed-precondition', 'Selected date is not scheduled for this doctor.');
    }

    const doctorName = doctorSnap.exists ? doctorSnap.data()!.name : fallback.doctorName;
    const doctorSpecialty = doctorSnap.exists
      ? doctorSnap.data()!.specialty
      : fallback.doctorSpecialty;
    const sessionLabel = schedData?.label || fallback.label;
    const appointmentTime = schedData?.displayTime || fallback.displayTime;

    const slotData = slotSnap.exists ? slotSnap.data()! : null;
    if (slotData && slotData.isOpen === false) {
      throw new HttpsError('failed-precondition', 'Booking for this date has been closed.');
    }

    const activeCapacity = slotData
      ? Number(slotData.maxCapacity || 0)
      : Number(schedData?.maxCapacity || 0);
    const currentBooked = slotData ? Number(slotData.bookedCount || 0) : 0;
    const currentLastSerial = slotData ? Number(slotData.lastSerial || 0) : 0;

    if (activeCapacity > 0 && currentBooked >= activeCapacity) {
      throw new HttpsError('resource-exhausted', 'This session has reached its maximum limit.');
    }

    const nextBooked = currentBooked + 1;
    const nextSerial = currentLastSerial + 1;
    const appointmentId = `apt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const confirmationId = generateConfirmationId(chosenDate);
    const lookupHash = sha256Hex(`${confirmationId}:${phone10}`);
    const verifyToken = crypto.randomBytes(16).toString('hex');
    const verifyHash = sha256Hex(`verify:${verifyToken}`);
    const now = admin.firestore.FieldValue.serverTimestamp();

    tx.set(
      slotRef,
      {
        slotId,
        doctorId: cleanDoctorId,
        sessionId: cleanSessionId,
        appointmentDate: chosenDate,
        maxCapacity: activeCapacity,
        bookedCount: nextBooked,
        lastSerial: nextSerial,
        isOpen: true,
        updatedAt: now,
      },
      { merge: true }
    );

    tx.set(db.doc(`booking_counters/${slotId}`), {
      counterId: slotId,
      doctorId: cleanDoctorId,
      sessionId: cleanSessionId,
      appointmentDate: chosenDate,
      lastSerial: nextSerial,
      updatedAt: now,
    });

    tx.set(db.doc(`appointments/${appointmentId}`), {
      appointmentId,
      confirmationId,
      patientName: cleanName,
      patientPhone: phone10,
      doctorId: cleanDoctorId,
      doctorName,
      doctorSpecialty,
      sessionId: cleanSessionId,
      sessionLabel,
      appointmentDate: chosenDate,
      appointmentTime,
      serialNumber: nextSerial,
      patientsAheadAtBooking: currentBooked,
      bookingStatus: 'confirmed',
      bookingSource: source,
      lookupHash,
      lockHash,
      verifyHash,
      createdAt: now,
      updatedAt: now,
    });

    tx.set(db.doc(`booking_lookups/${lookupHash}`), {
      appointmentId,
      confirmationId,
      patientName: cleanName,
      doctorId: cleanDoctorId,
      doctorName,
      doctorSpecialty,
      sessionId: cleanSessionId,
      sessionLabel,
      appointmentDate: chosenDate,
      appointmentTime,
      serialNumber: nextSerial,
      patientsAheadAtBooking: currentBooked,
      bookingStatus: 'confirmed',
      createdAt: now,
      updatedAt: now,
    });

    // Strictly PII-free public QR verification record
    tx.set(db.doc(`booking_verifications/${verifyHash}`), {
      appointmentId,
      confirmationId,
      doctorId: cleanDoctorId,
      doctorName,
      doctorSpecialty,
      sessionId: cleanSessionId,
      sessionLabel,
      appointmentDate: chosenDate,
      appointmentTime,
      serialNumber: nextSerial,
      bookingStatus: 'confirmed',
      createdAt: now,
      updatedAt: now,
    });

    tx.set(lockRef, {
      appointmentId,
      doctorId: cleanDoctorId,
      sessionId: cleanSessionId,
      appointmentDate: chosenDate,
      createdAt: now,
    });

    return {
      appointmentId,
      confirmationId,
      patientName: cleanName,
      doctorId: cleanDoctorId,
      doctorName,
      doctorSpecialty,
      sessionId: cleanSessionId,
      sessionLabel,
      appointmentDate: chosenDate,
      appointmentTime,
      serialNumber: nextSerial,
      patientsAheadAtBooking: currentBooked,
      bookingStatus: 'confirmed',
      verifyToken,
    };
  });
});

export const lookupAppointment = onCall({ cors: true }, async (request) => {
  const confirmationId = String(request.data?.confirmationId || '').trim().toUpperCase();
  const phone10 = normalizePhone(request.data?.patientPhone || '');

  if (!/^SRK-\d{6}-[A-Z0-9]{6}$/.test(confirmationId) || !/^[6-9]\d{9}$/.test(phone10)) {
    throw new HttpsError('invalid-argument', 'Enter a valid Confirmation ID and 10-digit mobile number.');
  }

  const lookupHash = sha256Hex(`${confirmationId}:${phone10}`);
  const snap = await db.doc(`booking_lookups/${lookupHash}`).get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'No booking matched that Confirmation ID and mobile number.');
  }

  return snap.data();
});

export const verifyAppointment = onCall({ cors: true }, async (request) => {
  const token = String(request.data?.verifyToken || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(token)) {
    throw new HttpsError('invalid-argument', 'Invalid verification token.');
  }
  const verifyHash = sha256Hex(`verify:${token}`);
  const snap = await db.doc(`booking_verifications/${verifyHash}`).get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Appointment reference not found.');
  }
  return snap.data();
});

export const resolveAdminLogin = onCall({ cors: true }, async (request) => {
  const userId = String(request.data?.userId || '').trim().toLowerCase();
  const expectedUser = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
  const expectedEmail = (process.env.ADMIN_EMAIL || '').trim();

  if (!expectedUser || !expectedEmail) {
    throw new HttpsError('failed-precondition', 'Admin User ID mapping is not configured.');
  }

  const a = Buffer.from(userId, 'utf8');
  const b = Buffer.from(expectedUser, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpsError('unauthenticated', 'Invalid administrator User ID.');
  }

  return { email: expectedEmail };
});

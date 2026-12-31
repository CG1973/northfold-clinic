import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  type FieldValue,
} from 'firebase/firestore';
import type {
  Clinic,
  ClinicStatus,
  ManagementBillingCycle,
  ManagementPaymentStatus,
  PrivateBillingRecord,
  PublicClinicProfile,
} from '../types';
import {
  getPrivateBillingDocPath,
  getPublicClinicProfileDocPath,
} from './clinicCollectionPaths';
import { normalizeClinicSlug } from './clinicConfig';
import { db, handleFirestoreError, OperationType } from './firebase';

const VALID_CLINIC_STATUSES = new Set<ClinicStatus>([
  'active',
  'setup_pending',
  'suspended',
  'archived',
]);
const VALID_BILLING_CYCLES = new Set<ManagementBillingCycle>([
  'none',
  'monthly',
  'quarterly',
  'annual',
  'one_time',
]);
const VALID_PAYMENT_STATUSES = new Set<ManagementPaymentStatus>([
  'not_applicable',
  'pending',
  'paid',
  'overdue',
  'waived',
]);
const SAFE_PREFIX_PATTERN = /^[A-Z0-9]{2,6}$/;
const SAFE_RECORD_ID_PATTERN = /^[a-zA-Z0-9_-]{1,180}$/;
const SAFE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Exact allowlist mirroring `isValidPublicClinicProfile` in `firestore.rules`.
 * Strictly excludes `ownerUid`, `ownerEmail`, `managementService`, `statsSummary`,
 * `maxDoctors`, and `isLegacyRoot`.
 */
export const PUBLIC_CLINIC_PROFILE_ALLOWED_KEYS = [
  'clinicId',
  'slug',
  'name',
  'nameBn',
  'shortName',
  'shortNameBn',
  'status',
  'branding',
  'contact',
  'address',
  'addressBn',
  'phone',
  'medicinePhone',
  'whatsappNumber',
  'email',
  'description',
  'descriptionBn',
  'openingHours',
  'openingHoursBn',
  'weeklyClosedDays',
  'additionalInfo',
  'additionalInfoBn',
  'notices',
  'bookingPrefix',
  'publicBookingUrl',
  'timezone',
  'updatedAt',
] as const;

export const PRIVATE_BILLING_RECORD_ALLOWED_KEYS = [
  'recordId',
  'clinicId',
  'serviceChargeAmount',
  'serviceChargeCurrency',
  'billingCycle',
  'paymentStatus',
  'lastPaymentDate',
  'billingNote',
  'updatedAt',
] as const;

function assignOptString(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
  maxLen: number
): void {
  if (typeof value === 'string') {
    target[key] = value.trim().slice(0, maxLen);
  }
}

/**
 * Builds a strictly sanitized public-safe clinic profile payload matching
 * `/clinics/{clinicId}/public_profile/main` in `firestore.rules`.
 * Never copies private governance, owner identity, or billing fields.
 */
export function buildPublicClinicProfilePayload(
  clinic: Pick<
    Clinic,
    | 'clinicId'
    | 'slug'
    | 'name'
    | 'nameBn'
    | 'shortName'
    | 'shortNameBn'
    | 'status'
    | 'branding'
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
    | 'notices'
    | 'bookingPrefix'
    | 'publicBookingUrl'
    | 'timezone'
  > & { contact?: Record<string, unknown> },
  updatedAtValue: unknown = serverTimestamp()
): Record<string, unknown> {
  const clinicId = normalizeClinicSlug(clinic.clinicId);
  const slug = normalizeClinicSlug(clinic.slug);
  if (!clinicId || !slug) {
    throw new Error('Invalid clinicId or slug for public clinic profile.');
  }

  const name = (clinic.name || '').trim();
  if (name.length < 2 || name.length > 160) {
    throw new Error('Clinic name must be between 2 and 160 characters.');
  }

  if (!VALID_CLINIC_STATUSES.has(clinic.status)) {
    throw new Error(`Invalid clinic status: "${String(clinic.status)}".`);
  }

  const payload: Record<string, unknown> = {
    clinicId,
    slug,
    name,
    status: clinic.status,
    updatedAt: updatedAtValue,
  };

  assignOptString(payload, 'nameBn', clinic.nameBn, 180);
  assignOptString(payload, 'shortName', clinic.shortName, 80);
  assignOptString(payload, 'shortNameBn', clinic.shortNameBn, 100);
  if (clinic.branding && typeof clinic.branding === 'object') {
    payload.branding = { ...clinic.branding };
  }
  if (clinic.contact && typeof clinic.contact === 'object') {
    payload.contact = { ...clinic.contact };
  }
  assignOptString(payload, 'address', clinic.address, 240);
  assignOptString(payload, 'addressBn', clinic.addressBn, 280);
  assignOptString(payload, 'phone', clinic.phone, 30);
  assignOptString(payload, 'medicinePhone', clinic.medicinePhone, 30);
  assignOptString(payload, 'whatsappNumber', clinic.whatsappNumber, 30);
  assignOptString(payload, 'email', clinic.email, 180);
  assignOptString(payload, 'description', clinic.description, 600);
  assignOptString(payload, 'descriptionBn', clinic.descriptionBn, 700);
  assignOptString(payload, 'openingHours', clinic.openingHours, 120);
  assignOptString(payload, 'openingHoursBn', clinic.openingHoursBn, 140);
  if (Array.isArray(clinic.weeklyClosedDays)) {
    payload.weeklyClosedDays = clinic.weeklyClosedDays
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .slice(0, 7);
  }
  assignOptString(payload, 'additionalInfo', clinic.additionalInfo, 400);
  assignOptString(payload, 'additionalInfoBn', clinic.additionalInfoBn, 460);
  if (Array.isArray(clinic.notices)) {
    payload.notices = clinic.notices.slice(0, 20).map((n) => ({ ...n }));
  }
  if (typeof clinic.bookingPrefix === 'string' && clinic.bookingPrefix.trim()) {
    const prefix = clinic.bookingPrefix.trim().toUpperCase();
    if (!SAFE_PREFIX_PATTERN.test(prefix)) {
      throw new Error(`Invalid bookingPrefix: "${clinic.bookingPrefix}".`);
    }
    payload.bookingPrefix = prefix;
  }
  assignOptString(payload, 'publicBookingUrl', clinic.publicBookingUrl, 260);
  assignOptString(payload, 'timezone', clinic.timezone, 60);

  return payload;
}

/**
 * Validates and builds a private billing ledger payload matching
 * `/clinics/{clinicId}/private_billing/{recordId}` in `firestore.rules`.
 * Rejects any authorization flags so governance remains strictly in `/clinics/{clinicId}.managementService`.
 */
export function buildPrivateBillingRecordPayload(
  clinicIdRaw: string,
  record: Omit<PrivateBillingRecord, 'clinicId' | 'updatedAt'> & Record<string, unknown>,
  updatedAtValue: unknown = serverTimestamp()
): Record<string, unknown> {
  const clinicId = normalizeClinicSlug(clinicIdRaw);
  if (!clinicId) {
    throw new Error(`Invalid clinicId for private billing record: "${clinicIdRaw}".`);
  }

  const recordId = (record.recordId || '').trim();
  if (!SAFE_RECORD_ID_PATTERN.test(recordId)) {
    throw new Error(`Invalid billing recordId: "${record.recordId}".`);
  }

  // Explicitly block authorization/governance flags from entering private_billing
  for (const forbiddenKey of ['mode', 'ownerAuthorized', 'authorizationScope', 'authorizedByUid', 'authorizedAt', 'revokedAt']) {
    if (forbiddenKey in record && record[forbiddenKey] !== undefined) {
      throw new Error(`Forbidden authorization field "${forbiddenKey}" in private_billing record.`);
    }
  }

  if (
    typeof record.serviceChargeAmount !== 'number' ||
    !Number.isFinite(record.serviceChargeAmount) ||
    record.serviceChargeAmount < 0 ||
    record.serviceChargeAmount > 1_000_000
  ) {
    throw new Error('serviceChargeAmount must be a finite number between 0 and 1,000,000.');
  }

  if (record.serviceChargeCurrency !== 'INR') {
    throw new Error('serviceChargeCurrency must be "INR".');
  }

  if (!VALID_BILLING_CYCLES.has(record.billingCycle)) {
    throw new Error(`Invalid billingCycle: "${String(record.billingCycle)}".`);
  }

  if (!VALID_PAYMENT_STATUSES.has(record.paymentStatus)) {
    throw new Error(`Invalid paymentStatus: "${String(record.paymentStatus)}".`);
  }

  const payload: Record<string, unknown> = {
    recordId,
    clinicId,
    serviceChargeAmount: record.serviceChargeAmount,
    serviceChargeCurrency: 'INR',
    billingCycle: record.billingCycle,
    paymentStatus: record.paymentStatus,
    updatedAt: updatedAtValue,
  };

  if (record.lastPaymentDate === null) {
    payload.lastPaymentDate = null;
  } else if (typeof record.lastPaymentDate === 'string' && record.lastPaymentDate.trim()) {
    const cleanDate = record.lastPaymentDate.trim();
    if (!SAFE_DATE_PATTERN.test(cleanDate)) {
      throw new Error(`Invalid lastPaymentDate format: "${cleanDate}". Expected YYYY-MM-DD.`);
    }
    payload.lastPaymentDate = cleanDate;
  }

  if (typeof record.billingNote === 'string') {
    payload.billingNote = record.billingNote.trim().slice(0, 300);
  }

  return payload;
}

export async function getPublicClinicProfile(
  clinicId: string
): Promise<PublicClinicProfile | null> {
  const path = getPublicClinicProfileDocPath(clinicId);
  try {
    const snap = await getDoc(doc(db, path));
    if (!snap.exists()) return null;
    return snap.data() as PublicClinicProfile;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function savePublicClinicProfile(clinic: Clinic): Promise<void> {
  const path = getPublicClinicProfileDocPath(clinic.clinicId);
  const payload = buildPublicClinicProfilePayload(
    clinic,
    serverTimestamp() as FieldValue
  );
  try {
    await setDoc(doc(db, path), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function savePrivateBillingRecord(
  clinicId: string,
  record: Omit<PrivateBillingRecord, 'clinicId' | 'updatedAt'>
): Promise<void> {
  const path = getPrivateBillingDocPath(clinicId, record.recordId);
  const payload = buildPrivateBillingRecordPayload(
    clinicId,
    record,
    serverTimestamp() as FieldValue
  );
  try {
    await setDoc(doc(db, path), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listPrivateBillingRecords(
  clinicId: string
): Promise<PrivateBillingRecord[]> {
  const normalized = normalizeClinicSlug(clinicId);
  if (!normalized) {
    throw new Error(`Invalid clinicId: "${clinicId}".`);
  }
  const collPath = `clinics/${normalized}/private_billing`;
  try {
    const snap = await getDocs(collection(db, collPath));
    return snap.docs.map((d) => d.data() as PrivateBillingRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, collPath);
  }
}

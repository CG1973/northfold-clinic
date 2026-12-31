import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type {
  AuditLog,
  Clinic,
  ClinicManagementService,
  ClinicStatus,
  ManagementBillingCycle,
  ManagementMode,
  ManagementPaymentStatus,
} from '../types';
import {
  CLINIC_ADMINS_COLLECTION_PATH,
  CLINICS_COLLECTION_PATH,
  PLATFORM_AUDIT_LOGS_PATH,
  getClinicAdminDocPath,
  getClinicDocPath,
  getPrivateBillingDocPath,
} from './clinicCollectionPaths';
import { getLegacyRootClinic, normalizeClinicSlug, resolveClinicSyncBySlug } from './clinicConfig';
import { buildPrivateBillingRecordPayload } from './clinicProfileService';
import { generateSafeId, normalizeBookingPrefix } from './crypto';
import { getTodayIST } from './dateUtils';
import { db } from './firebase';

const VALID_CLINIC_STATUSES = new Set<ClinicStatus>([
  'active',
  'setup_pending',
  'suspended',
  'archived',
]);
const VALID_MANAGEMENT_MODES = new Set<ManagementMode>([
  'SELF_MANAGED',
  'NORTHFOLD_MANAGED',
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
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SAFE_UID_PATTERN = /^[a-zA-Z0-9_-]{4,128}$/;

export interface MasterActor {
  uid: string;
  email: string | null;
}

export interface CreateClinicInput {
  clinicId: string;
  name: string;
  nameBn?: string;
  shortName?: string;
  shortNameBn?: string;
  bookingPrefix: string;
  status: ClinicStatus;
  phone?: string;
  address?: string;
  addressBn?: string;
  ownerUid?: string;
  ownerEmail?: string;
  managementMode: ManagementMode;
  serviceChargeAmount: number;
  billingCycle: ManagementBillingCycle;
  paymentStatus: ManagementPaymentStatus;
  billingNote?: string;
}

export interface UpdateClinicInput {
  name?: string;
  nameBn?: string;
  status?: ClinicStatus;
  phone?: string;
  address?: string;
  addressBn?: string;
  bookingPrefix?: string;
  serviceChargeAmount?: number;
  billingCycle?: ManagementBillingCycle;
  paymentStatus?: ManagementPaymentStatus;
  billingNote?: string;
}

/**
 * Generates a clean lowercase slug suggestion from a clinic name.
 */
export function suggestClinicSlug(rawName: string): string {
  return rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * Suggests a 2-6 character uppercase booking confirmation prefix from a clinic name.
 */
export function suggestBookingPrefix(rawName: string): string {
  const letters = rawName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 3);
  return letters.length >= 2 ? letters : 'CLN';
}

function getBillingPeriodId(): string {
  return getTodayIST().slice(0, 7); // YYYY-MM
}

export function buildPlatformAuditLogPayload(
  actor: MasterActor,
  action: string,
  targetType: string,
  targetId: string,
  summary: string,
  logId: string,
  timestamp: unknown = serverTimestamp()
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    logId,
    actorUid: actor.uid,
    action: action.trim().slice(0, 80),
    targetType: targetType.trim().slice(0, 60),
    targetId: targetId.trim().slice(0, 180),
    summary: summary.trim().slice(0, 360),
    createdAt: timestamp,
  };
  if (actor.email && actor.email.trim()) {
    payload.actorEmail = actor.email.trim().slice(0, 180);
  }
  return payload;
}

export function buildMasterBillingEventPayload(
  clinicId: string,
  actor: MasterActor,
  eventType: 'charge_updated' | 'payment_status_updated',
  details: {
    previousChargeAmount?: number;
    nextChargeAmount?: number;
    previousPaymentStatus?: ManagementPaymentStatus;
    nextPaymentStatus?: ManagementPaymentStatus;
    summary: string;
  },
  eventId: string,
  timestamp: unknown = serverTimestamp()
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    eventId,
    clinicId,
    actorUid: actor.uid,
    actorRole: 'master_admin',
    eventType,
    summary: details.summary.trim().slice(0, 360),
    createdAt: timestamp,
  };
  if (actor.email && actor.email.trim()) {
    payload.actorEmail = actor.email.trim().slice(0, 180);
  }
  if (typeof details.previousChargeAmount === 'number') {
    payload.previousChargeAmount = details.previousChargeAmount;
  }
  if (typeof details.nextChargeAmount === 'number') {
    payload.nextChargeAmount = details.nextChargeAmount;
  }
  if (details.previousPaymentStatus) {
    payload.previousPaymentStatus = details.previousPaymentStatus;
  }
  if (details.nextPaymentStatus) {
    payload.nextPaymentStatus = details.nextPaymentStatus;
  }
  return payload;
}

/**
 * Pure builder for creating `/clinics/{clinicId}` strictly matching `isValidClinicDoc`
 * and Master Admin create locks in `firestore.rules`:
 * - ALWAYS forces `ownerAuthorized: false`, `authorizationScope: []`, `isLegacyRoot: false`.
 * - Enforces `serviceChargeAmount: 0` and `paymentStatus: 'not_applicable' | 'waived'` for `SELF_MANAGED`.
 */
export function buildNewClinicDocPayload(
  input: CreateClinicInput,
  timestamp: unknown = serverTimestamp()
): { clinicId: string; payload: Record<string, unknown>; managementService: ClinicManagementService } {
  const clinicId = normalizeClinicSlug(input.clinicId);
  if (!clinicId) {
    throw new Error('Clinic ID must be lowercase letters, numbers, or hyphens (e.g. "apollo-care").');
  }
  if (clinicId === 'suraksha') {
    throw new Error('The slug "suraksha" is reserved for the existing root clinic.');
  }

  const name = input.name.trim();
  if (name.length < 2 || name.length > 160) {
    throw new Error('Clinic name must be between 2 and 160 characters.');
  }

  const bookingPrefix = normalizeBookingPrefix(input.bookingPrefix);

  if (!VALID_CLINIC_STATUSES.has(input.status)) {
    throw new Error(`Invalid clinic status: "${input.status}".`);
  }

  if (!VALID_MANAGEMENT_MODES.has(input.managementMode)) {
    throw new Error(`Invalid management mode: "${input.managementMode}".`);
  }

  const ownerUidRaw = input.ownerUid?.trim() || '';
  if (ownerUidRaw && !SAFE_UID_PATTERN.test(ownerUidRaw)) {
    throw new Error('Owner UID must be 4–128 alphanumeric, underscore, or hyphen characters.');
  }

  const ownerEmailRaw = input.ownerEmail?.trim().toLowerCase() || '';
  if (ownerEmailRaw && !EMAIL_PATTERN.test(ownerEmailRaw)) {
    throw new Error('Please enter a valid owner email address.');
  }

  const isSelfManaged = input.managementMode === 'SELF_MANAGED';
  const chargeAmount = isSelfManaged
    ? 0
    : Math.max(0, Math.min(1_000_000, Number(input.serviceChargeAmount) || 0));
  const billingCycle: ManagementBillingCycle = isSelfManaged
    ? 'none'
    : VALID_BILLING_CYCLES.has(input.billingCycle)
    ? input.billingCycle
    : 'monthly';
  const paymentStatus: ManagementPaymentStatus = isSelfManaged
    ? input.paymentStatus === 'waived'
      ? 'waived'
      : 'not_applicable'
    : VALID_PAYMENT_STATUSES.has(input.paymentStatus)
    ? input.paymentStatus
    : 'pending';

  const managementService: ClinicManagementService = {
    mode: input.managementMode,
    // Strictly NEVER pre-authorized by Master Admin
    ownerAuthorized: false,
    authorizationScope: [],
    serviceChargeAmount: chargeAmount,
    serviceChargeCurrency: 'INR',
    billingCycle,
    paymentStatus,
    ...(input.billingNote?.trim()
      ? { billingNote: input.billingNote.trim().slice(0, 300) }
      : {}),
  };

  const payload: Record<string, unknown> = {
    clinicId,
    slug: clinicId,
    name,
    status: input.status,
    isLegacyRoot: false,
    bookingPrefix,
    ownerUid: ownerUidRaw || null,
    ownerEmail: ownerEmailRaw || null,
    managementService,
    timezone: 'Asia/Kolkata',
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  if (input.nameBn?.trim()) payload.nameBn = input.nameBn.trim().slice(0, 180);
  if (input.shortName?.trim()) payload.shortName = input.shortName.trim().slice(0, 80);
  if (input.shortNameBn?.trim()) payload.shortNameBn = input.shortNameBn.trim().slice(0, 100);
  if (input.phone?.trim()) payload.phone = input.phone.trim().slice(0, 30);
  if (input.address?.trim()) payload.address = input.address.trim().slice(0, 240);
  if (input.addressBn?.trim()) payload.addressBn = input.addressBn.trim().slice(0, 280);

  return { clinicId, payload, managementService };
}

/**
 * Pure builder for Master Admin updates to `/clinics/{clinicId}` strictly honoring
 * `managementAuthFieldsUnchanged` (Branch A of `firestore.rules`).
 * Preserves `mode`, `ownerAuthorized`, `authorizationScope`, `authorizedByUid`, `authorizedAt`, `revokedAt`.
 */
export function buildClinicGovernanceUpdatePayload(
  existing: Clinic,
  updates: UpdateClinicInput,
  timestamp: unknown = serverTimestamp()
): {
  payload: Record<string, unknown>;
  billingChanged: boolean;
  chargeChanged: boolean;
  paymentStatusChanged: boolean;
  previousChargeAmount: number;
  nextChargeAmount: number;
  previousPaymentStatus: ManagementPaymentStatus;
  nextPaymentStatus: ManagementPaymentStatus;
  nextBillingCycle: ManagementBillingCycle;
  nextBillingNote: string;
} {
  const prevSvc: ClinicManagementService = existing.managementService ?? {
    mode: 'SELF_MANAGED',
    ownerAuthorized: false,
    authorizationScope: [],
    serviceChargeAmount: 0,
    serviceChargeCurrency: 'INR',
    billingCycle: 'none',
    paymentStatus: 'not_applicable',
  };

  const isSelfManaged = prevSvc.mode === 'SELF_MANAGED';
  const previousChargeAmount = Number(prevSvc.serviceChargeAmount) || 0;
  const previousPaymentStatus: ManagementPaymentStatus = prevSvc.paymentStatus || 'not_applicable';

  const requestedCharge =
    updates.serviceChargeAmount !== undefined
      ? Number(updates.serviceChargeAmount)
      : previousChargeAmount;
  if (!Number.isFinite(requestedCharge) || requestedCharge < 0 || requestedCharge > 1_000_000) {
    throw new Error('Service charge amount must be between 0 and 1,000,000 INR.');
  }
  const nextChargeAmount = isSelfManaged ? 0 : requestedCharge;

  const nextBillingCycle: ManagementBillingCycle = isSelfManaged
    ? 'none'
    : updates.billingCycle && VALID_BILLING_CYCLES.has(updates.billingCycle)
    ? updates.billingCycle
    : prevSvc.billingCycle;

  let nextPaymentStatus: ManagementPaymentStatus =
    updates.paymentStatus && VALID_PAYMENT_STATUSES.has(updates.paymentStatus)
      ? updates.paymentStatus
      : previousPaymentStatus;
  if (isSelfManaged && nextPaymentStatus !== 'waived') {
    nextPaymentStatus = 'not_applicable';
  }

  const nextBillingNote =
    updates.billingNote !== undefined
      ? updates.billingNote.trim().slice(0, 300)
      : prevSvc.billingNote || '';

  const chargeChanged = nextChargeAmount !== previousChargeAmount;
  const paymentStatusChanged = nextPaymentStatus !== previousPaymentStatus;
  const billingChanged =
    chargeChanged ||
    paymentStatusChanged ||
    nextBillingCycle !== prevSvc.billingCycle ||
    nextBillingNote !== (prevSvc.billingNote || '');

  const payload: Record<string, unknown> = {
    clinicId: existing.clinicId,
    slug: existing.slug,
    name: updates.name?.trim() || existing.name,
    status:
      updates.status && VALID_CLINIC_STATUSES.has(updates.status)
        ? updates.status
        : existing.status,
    isLegacyRoot: existing.isLegacyRoot === true,
    ownerUid: existing.ownerUid ?? null,
    ownerEmail: existing.ownerEmail ?? null,
    bookingPrefix: updates.bookingPrefix
      ? normalizeBookingPrefix(updates.bookingPrefix)
      : existing.bookingPrefix,
    createdAt: existing.createdAt ?? timestamp,
    updatedAt: timestamp,
  };

  const nameBn = updates.nameBn !== undefined ? updates.nameBn.trim() : existing.nameBn;
  if (nameBn) payload.nameBn = nameBn.slice(0, 180);
  if (existing.shortName) payload.shortName = existing.shortName;
  if (existing.shortNameBn) payload.shortNameBn = existing.shortNameBn;

  const phone = updates.phone !== undefined ? updates.phone.trim() : existing.phone;
  if (phone) payload.phone = phone.slice(0, 30);
  const address = updates.address !== undefined ? updates.address.trim() : existing.address;
  if (address) payload.address = address.slice(0, 240);
  const addressBn =
    updates.addressBn !== undefined ? updates.addressBn.trim() : existing.addressBn;
  if (addressBn) payload.addressBn = addressBn.slice(0, 280);
  if (existing.timezone) payload.timezone = existing.timezone;
  if (existing.branding) payload.branding = { ...existing.branding };
  if (existing.notices) payload.notices = existing.notices.map((n) => ({ ...n }));
  if (existing.weeklyClosedDays) payload.weeklyClosedDays = [...existing.weeklyClosedDays];
  if (existing.publicBookingUrl) payload.publicBookingUrl = existing.publicBookingUrl;
  if (existing.statsSummary) payload.statsSummary = { ...existing.statsSummary };

  // Preserve ALL owner-controlled authorization fields verbatim
  const nextManagementService: Record<string, unknown> = {
    mode: prevSvc.mode,
    ownerAuthorized: prevSvc.ownerAuthorized === true,
    authorizationScope: Array.isArray(prevSvc.authorizationScope)
      ? [...prevSvc.authorizationScope]
      : [],
    serviceChargeAmount: nextChargeAmount,
    serviceChargeCurrency: 'INR',
    billingCycle: nextBillingCycle,
    paymentStatus: nextPaymentStatus,
  };
  if ('authorizedByUid' in prevSvc) {
    nextManagementService.authorizedByUid = prevSvc.authorizedByUid ?? null;
  }
  if ('authorizedAt' in prevSvc) {
    nextManagementService.authorizedAt = prevSvc.authorizedAt ?? null;
  }
  if ('revokedAt' in prevSvc) {
    nextManagementService.revokedAt = prevSvc.revokedAt ?? null;
  }
  if ('lastPaymentDate' in prevSvc) {
    nextManagementService.lastPaymentDate = prevSvc.lastPaymentDate ?? null;
  }
  if (nextBillingNote) {
    nextManagementService.billingNote = nextBillingNote;
  }

  payload.managementService = nextManagementService;

  return {
    payload,
    billingChanged,
    chargeChanged,
    paymentStatusChanged,
    previousChargeAmount,
    nextChargeAmount,
    previousPaymentStatus,
    nextPaymentStatus,
    nextBillingCycle,
    nextBillingNote,
  };
}

/**
 * Pure builder for `/clinic_admins/{uid}` matching `isValidClinicAdmin` in `firestore.rules`.
 */
export function buildClinicOwnerAdminPayload(
  uidRaw: string,
  emailRaw: string,
  displayNameRaw: string | undefined,
  existingAssignedClinicIds: string[],
  targetClinicId: string,
  createdByUid: string,
  existingCreatedAt: Timestamp | string | undefined,
  timestamp: unknown = serverTimestamp()
): Record<string, unknown> {
  const uid = uidRaw.trim();
  if (!SAFE_UID_PATTERN.test(uid)) {
    throw new Error('Owner UID must be 4–128 alphanumeric, underscore, or hyphen characters.');
  }
  const email = emailRaw.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    throw new Error('Please enter a valid owner email address.');
  }
  const clinicId = normalizeClinicSlug(targetClinicId);
  if (!clinicId) {
    throw new Error('Invalid clinic ID.');
  }

  const mergedAssigned = Array.from(
    new Set([clinicId, ...existingAssignedClinicIds.filter((id) => Boolean(normalizeClinicSlug(id)))])
  ).slice(0, 20);

  const payload: Record<string, unknown> = {
    uid,
    email,
    role: 'clinic_admin',
    assignedClinicIds: mergedAssigned,
    isOwner: true,
    status: 'active',
    createdBy: createdByUid.slice(0, 128),
    createdAt: existingCreatedAt ?? timestamp,
    updatedAt: timestamp,
  };
  if (displayNameRaw?.trim()) {
    payload.displayName = displayNameRaw.trim().slice(0, 120);
  }
  return payload;
}

export function extractRuleSafeErrorMessage(err: unknown): { code: string; message: string } {
  const maybeCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code.replace(/^firestore\//, '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (maybeCode === 'permission-denied' || rawMessage.toLowerCase().includes('permission')) {
    return {
      code: 'permission-denied',
      message:
        'Firestore denied this action. Ensure updated firestore.rules are published to database ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe and your Master Admin account is active.',
    };
  }
  return {
    code: maybeCode || 'unknown',
    message: rawMessage || 'Unexpected Firestore error.',
  };
}

export async function listClinicsFromFirestore(): Promise<Clinic[]> {
  const snap = await getDocs(collection(db, CLINICS_COLLECTION_PATH));
  const list = snap.docs.map((d) => d.data() as Clinic);
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listRecentPlatformAuditLogs(limitCount = 15): Promise<AuditLog[]> {
  const snap = await getDocs(collection(db, PLATFORM_AUDIT_LOGS_PATH));
  const logs = snap.docs.map((d) => d.data() as AuditLog);
  logs.sort((a, b) => {
    const ta = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : 0;
    const tb = b.createdAt && typeof b.createdAt.toMillis === 'function' ? b.createdAt.toMillis() : 0;
    return tb - ta;
  });
  return logs.slice(0, limitCount);
}

/**
 * Atomically creates a new clinic governance document (`/clinics/{clinicId}`),
 * optional `/clinics/{clinicId}/private_billing/{YYYY-MM}` ledger entry, and an immutable
 * `/platform_audit_logs/{logId}` entry.
 *
 * NOTE: `public_profile/main` is intentionally NOT written here because a freshly created clinic
 * starts with `ownerAuthorized: false`, so per `firestore.rules` Master Admin does not yet hold
 * the `'settings'` operational scope required to write `/clinics/{clinicId}/public_profile/main`.
 */
export async function createClinicRecord(
  input: CreateClinicInput,
  actor: MasterActor
): Promise<{ clinicId: string }> {
  const { clinicId, payload, managementService } = buildNewClinicDocPayload(input);
  const clinicRef = doc(db, getClinicDocPath(clinicId));
  const existingSnap = await getDoc(clinicRef);
  if (existingSnap.exists()) {
    throw new Error(`A clinic with ID "${clinicId}" already exists.`);
  }

  const batch = writeBatch(db);
  batch.set(clinicRef, payload);

  const logId = generateSafeId('plog');
  batch.set(
    doc(db, `${PLATFORM_AUDIT_LOGS_PATH}/${logId}`),
    buildPlatformAuditLogPayload(
      actor,
      'clinic_created',
      'clinic',
      clinicId,
      `Created clinic "${input.name.trim()}" (${clinicId}), mode=${managementService.mode}, status=${input.status}, charge=INR ${managementService.serviceChargeAmount}.`,
      logId
    )
  );

  if (managementService.mode === 'NORTHFOLD_MANAGED') {
    const periodId = getBillingPeriodId();
    const billingPayload = buildPrivateBillingRecordPayload(clinicId, {
      recordId: periodId,
      serviceChargeAmount: managementService.serviceChargeAmount,
      serviceChargeCurrency: 'INR',
      billingCycle: managementService.billingCycle,
      paymentStatus: managementService.paymentStatus,
      billingNote: managementService.billingNote,
    });
    batch.set(doc(db, getPrivateBillingDocPath(clinicId, periodId)), billingPayload);
  }

  await batch.commit();
  return { clinicId };
}

export async function updateClinicGovernanceAndBilling(
  existing: Clinic,
  updates: UpdateClinicInput,
  actor: MasterActor
): Promise<void> {
  const result = buildClinicGovernanceUpdatePayload(existing, updates);
  const batch = writeBatch(db);
  const clinicRef = doc(db, getClinicDocPath(existing.clinicId));
  batch.set(clinicRef, result.payload);

  const logId = generateSafeId('plog');
  batch.set(
    doc(db, `${PLATFORM_AUDIT_LOGS_PATH}/${logId}`),
    buildPlatformAuditLogPayload(
      actor,
      result.billingChanged ? 'clinic_billing_updated' : 'clinic_updated',
      'clinic',
      existing.clinicId,
      `Updated "${result.payload.name}" (${existing.clinicId}): status=${result.payload.status}, charge=INR ${result.nextChargeAmount}, payment=${result.nextPaymentStatus}.`,
      logId
    )
  );

  if (result.billingChanged) {
    const periodId = getBillingPeriodId();
    batch.set(
      doc(db, getPrivateBillingDocPath(existing.clinicId, periodId)),
      buildPrivateBillingRecordPayload(existing.clinicId, {
        recordId: periodId,
        serviceChargeAmount: result.nextChargeAmount,
        serviceChargeCurrency: 'INR',
        billingCycle: result.nextBillingCycle,
        paymentStatus: result.nextPaymentStatus,
        billingNote: result.nextBillingNote || undefined,
      })
    );
  }

  if (result.chargeChanged) {
    const eventId = generateSafeId('evt');
    batch.set(
      doc(db, `clinics/${existing.clinicId}/service_authorization_history/${eventId}`),
      buildMasterBillingEventPayload(
        existing.clinicId,
        actor,
        'charge_updated',
        {
          previousChargeAmount: result.previousChargeAmount,
          nextChargeAmount: result.nextChargeAmount,
          summary: `Management charge updated from INR ${result.previousChargeAmount} to INR ${result.nextChargeAmount}.`,
        },
        eventId
      )
    );
  }

  if (result.paymentStatusChanged) {
    const eventId = generateSafeId('evt');
    batch.set(
      doc(db, `clinics/${existing.clinicId}/service_authorization_history/${eventId}`),
      buildMasterBillingEventPayload(
        existing.clinicId,
        actor,
        'payment_status_updated',
        {
          previousPaymentStatus: result.previousPaymentStatus,
          nextPaymentStatus: result.nextPaymentStatus,
          summary: `Payment status updated from ${result.previousPaymentStatus} to ${result.nextPaymentStatus}.`,
        },
        eventId
      )
    );
  }

  await batch.commit();
}

export async function assignClinicOwnerAccount(
  existing: Clinic,
  ownerUid: string,
  ownerEmail: string,
  displayName: string | undefined,
  actor: MasterActor
): Promise<void> {
  const cleanUid = ownerUid.trim();
  if (!SAFE_UID_PATTERN.test(cleanUid)) {
    throw new Error('Owner UID must be 4–128 alphanumeric, underscore, or hyphen characters.');
  }
  const cleanEmail = ownerEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(cleanEmail)) {
    throw new Error('Please enter a valid owner email address.');
  }

  const adminRef = doc(db, getClinicAdminDocPath(cleanUid));
  const adminSnap = await getDoc(adminRef);
  const existingAdminData = adminSnap.exists() ? adminSnap.data() : null;
  const existingAssigned: string[] = Array.isArray(existingAdminData?.assignedClinicIds)
    ? existingAdminData.assignedClinicIds.filter((id): id is string => typeof id === 'string')
    : [];

  const adminPayload = buildClinicOwnerAdminPayload(
    cleanUid,
    cleanEmail,
    displayName,
    existingAssigned,
    existing.clinicId,
    actor.uid,
    existingAdminData?.createdAt
  );

  const clinicUpdate = buildClinicGovernanceUpdatePayload(existing, {});
  clinicUpdate.payload.ownerUid = cleanUid;
  clinicUpdate.payload.ownerEmail = cleanEmail;

  const batch = writeBatch(db);
  batch.set(doc(db, getClinicDocPath(existing.clinicId)), clinicUpdate.payload);
  batch.set(adminRef, adminPayload);

  const logId = generateSafeId('plog');
  batch.set(
    doc(db, `${PLATFORM_AUDIT_LOGS_PATH}/${logId}`),
    buildPlatformAuditLogPayload(
      actor,
      'clinic_owner_assigned',
      CLINIC_ADMINS_COLLECTION_PATH,
      `${existing.clinicId}:${cleanUid}`,
      `Assigned owner ${cleanEmail} (${cleanUid}) to clinic "${existing.name}" (${existing.clinicId}).`,
      logId
    )
  );

  await batch.commit();
}

export type InitialBootstrapClinicKind = 'suraksha' | 'suniti';

/**
 * Pure builder for bootstrapping the initial Suraksha (`isLegacyRoot: true`) or
 * Suniti (`isLegacyRoot: false`) clinic governance document in `/clinics/{clinicId}`.
 * Strictly satisfies `isValidClinicDoc` and `isValidManagementService`:
 * - Always `SELF_MANAGED`, `ownerAuthorized: false`, `authorizationScope: []`,
 *   `serviceChargeAmount: 0`, `paymentStatus: 'not_applicable'`.
 * - Does not write any doctors, schedules, patients, or appointments.
 */
export function buildInitialClinicBootstrapPayload(
  kind: InitialBootstrapClinicKind,
  timestamp: unknown = serverTimestamp()
): { clinicId: string; payload: Record<string, unknown> } {
  const source =
    kind === 'suraksha' ? getLegacyRootClinic() : resolveClinicSyncBySlug('suniti');
  if (!source) {
    throw new Error(`Initial clinic configuration for "${kind}" is missing.`);
  }

  const clinicId = kind;
  const managementService: ClinicManagementService = {
    mode: 'SELF_MANAGED',
    ownerAuthorized: false,
    authorizationScope: [],
    serviceChargeAmount: 0,
    serviceChargeCurrency: 'INR',
    billingCycle: 'none',
    paymentStatus: 'not_applicable',
  };

  const payload: Record<string, unknown> = {
    clinicId,
    slug: clinicId,
    name: source.name.trim().slice(0, 160),
    status: 'active',
    isLegacyRoot: kind === 'suraksha',
    bookingPrefix: normalizeBookingPrefix(source.bookingPrefix),
    branding: { ...source.branding },
    ownerUid: null,
    ownerEmail: null,
    managementService,
    timezone: source.timezone || 'Asia/Kolkata',
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  if (source.nameBn?.trim()) payload.nameBn = source.nameBn.trim().slice(0, 180);
  if (source.shortName?.trim()) payload.shortName = source.shortName.trim().slice(0, 80);
  if (source.shortNameBn?.trim()) payload.shortNameBn = source.shortNameBn.trim().slice(0, 100);
  if (source.phone?.trim()) payload.phone = source.phone.trim().slice(0, 30);
  if (source.medicinePhone?.trim()) {
    payload.medicinePhone = source.medicinePhone.trim().slice(0, 30);
  }
  if (source.address?.trim()) payload.address = source.address.trim().slice(0, 240);
  if (source.addressBn?.trim()) payload.addressBn = source.addressBn.trim().slice(0, 280);
  if (source.openingHours?.trim()) {
    payload.openingHours = source.openingHours.trim().slice(0, 160);
  }
  if (source.openingHoursBn?.trim()) {
    payload.openingHoursBn = source.openingHoursBn.trim().slice(0, 200);
  }
  if (Array.isArray(source.weeklyClosedDays) && source.weeklyClosedDays.length > 0) {
    payload.weeklyClosedDays = source.weeklyClosedDays.slice(0, 7);
  }
  if (source.publicBookingUrl?.trim()) {
    payload.publicBookingUrl = source.publicBookingUrl.trim().slice(0, 240);
  }

  return { clinicId, payload };
}

/**
 * Registers the initial Suraksha or Suniti governance record in `/clinics/{clinicId}`
 * if it does not already exist, along with an immutable `/platform_audit_logs/{logId}` entry.
 * Never modifies existing bookings, doctors, schedules, or settings.
 */
export async function bootstrapInitialClinic(
  kind: InitialBootstrapClinicKind,
  actor: MasterActor
): Promise<{ clinicId: string; alreadyExisted: boolean }> {
  const { clinicId, payload } = buildInitialClinicBootstrapPayload(kind);
  const clinicRef = doc(db, getClinicDocPath(clinicId));
  const existingSnap = await getDoc(clinicRef);
  if (existingSnap.exists()) {
    return { clinicId, alreadyExisted: true };
  }

  const batch = writeBatch(db);
  batch.set(clinicRef, payload);

  const logId = generateSafeId('plog');
  batch.set(
    doc(db, `${PLATFORM_AUDIT_LOGS_PATH}/${logId}`),
    buildPlatformAuditLogPayload(
      actor,
      'clinic_registered',
      'clinic',
      clinicId,
      `Registered initial clinic "${String(payload.name)}" (${clinicId}), isLegacyRoot=${String(payload.isLegacyRoot)}, mode=SELF_MANAGED.`,
      logId
    )
  );

  await batch.commit();
  return { clinicId, alreadyExisted: false };
}


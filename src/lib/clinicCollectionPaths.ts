import {
  collection,
  doc,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type Firestore,
} from 'firebase/firestore';
import type { Clinic } from '../types';
import {
  isLegacySurakshaClinic,
  LEGACY_DEFAULT_CLINIC_SLUG,
  normalizeClinicSlug,
} from './clinicConfig';

/**
 * Single source of truth for resolving Firestore collection & document paths
 * across the legacy Suraksha root clinic and isolated multi-tenant clinics.
 *
 * ISOLATION GUARANTEES:
 * - Only legacy Suraksha (`null`/`undefined`, `'suraksha'`, or `isLegacySurakshaClinic(clinic)`)
 *   maps to root collections (`doctors`, `appointments`, `booking_lookups`, etc.).
 * - Every other clinic (e.g. `suniti`) maps strictly under `clinics/{clinicId}/*`.
 * - Malformed or empty non-null clinic identifiers throw immediately and NEVER fall back
 *   to Suraksha's root collections.
 */

export const PLATFORM_AUDIT_LOGS_PATH = 'platform_audit_logs';
export const CLINICS_COLLECTION_PATH = 'clinics';
export const MASTER_ADMINS_COLLECTION_PATH = 'master_admins';
export const CLINIC_ADMINS_COLLECTION_PATH = 'clinic_admins';

export type ClinicCollectionKey =
  | 'doctors'
  | 'schedules'
  | 'dailySlots'
  | 'appointments'
  | 'bookingLookups'
  | 'bookingVerifications'
  | 'bookingLocks'
  | 'bookingCounters'
  | 'holidays'
  | 'settings'
  | 'auditLogs'
  | 'serviceAuthorizationHistory'
  | 'publicProfile'
  | 'privateBilling';

export interface ClinicCollectionPaths {
  clinicId: string;
  isLegacyRoot: boolean;
  doctors: string;
  schedules: string;
  dailySlots: string;
  appointments: string;
  bookingLookups: string;
  bookingVerifications: string;
  bookingLocks: string;
  bookingCounters: string;
  holidays: string;
  settings: string;
  settingsDocId: string;
  auditLogs: string;
  serviceAuthorizationHistory: string;
  publicProfile: string;
  privateBilling: string;
}

export type ClinicPathInput =
  | Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>
  | string
  | null
  | undefined;

export function getClinicDocPath(clinicId: string): string {
  const normalized = normalizeClinicSlug(clinicId);
  if (!normalized) {
    throw new Error('Invalid clinic ID.');
  }
  return `${CLINICS_COLLECTION_PATH}/${normalized}`;
}

export function getPublicClinicProfileDocPath(clinicId: string): string {
  return `${getClinicDocPath(clinicId)}/public_profile/main`;
}

export function getPrivateBillingDocPath(clinicId: string, recordId: string): string {
  const trimmed = recordId.trim();
  if (!trimmed || trimmed.includes('/') || !/^[a-zA-Z0-9_-]{1,180}$/.test(trimmed)) {
    throw new Error(`Invalid private billing record ID: "${recordId}".`);
  }
  return `${getClinicDocPath(clinicId)}/private_billing/${trimmed}`;
}

export function getMasterAdminDocPath(uid: string): string {
  const trimmed = uid.trim();
  if (!trimmed || trimmed.includes('/')) {
    throw new Error('Invalid Master Admin UID.');
  }
  return `${MASTER_ADMINS_COLLECTION_PATH}/${trimmed}`;
}

export function getClinicAdminDocPath(uid: string): string {
  const trimmed = uid.trim();
  if (!trimmed || trimmed.includes('/')) {
    throw new Error('Invalid Clinic Admin UID.');
  }
  return `${CLINIC_ADMINS_COLLECTION_PATH}/${trimmed}`;
}

/**
 * Resolves exact Firestore collection paths for a clinic without executing any network reads.
 */
export function resolveClinicCollectionPaths(
  clinic?: ClinicPathInput
): ClinicCollectionPaths {
  // Default omission strictly preserves legacy Suraksha root collections
  if (clinic === undefined || clinic === null) {
    return buildLegacySurakshaPaths();
  }

  if (typeof clinic === 'string') {
    const normalized = normalizeClinicSlug(clinic);
    if (!normalized) {
      throw new Error(`Invalid clinic identifier: "${clinic}".`);
    }
    if (normalized === LEGACY_DEFAULT_CLINIC_SLUG) {
      return buildLegacySurakshaPaths();
    }
    return buildTenantScopedPaths(normalized);
  }

  if (isLegacySurakshaClinic(clinic as Clinic)) {
    return buildLegacySurakshaPaths();
  }

  const normalizedId = normalizeClinicSlug(clinic.clinicId);
  if (!normalizedId) {
    throw new Error(`Invalid clinicId on clinic object: "${String(clinic.clinicId || '')}".`);
  }
  // Guard against misconfigured tenant objects trying to masquerade as legacy Suraksha root
  if (normalizedId === LEGACY_DEFAULT_CLINIC_SLUG && clinic.isLegacyRoot !== true) {
    throw new Error(
      'Suraksha clinic identifier requires explicit isLegacyRoot === true to access legacy root collections.'
    );
  }
  return buildTenantScopedPaths(normalizedId);
}

function buildLegacySurakshaPaths(): ClinicCollectionPaths {
  return {
    clinicId: LEGACY_DEFAULT_CLINIC_SLUG,
    isLegacyRoot: true,
    doctors: 'doctors',
    schedules: 'schedules',
    dailySlots: 'daily_slots',
    appointments: 'appointments',
    bookingLookups: 'booking_lookups',
    bookingVerifications: 'booking_verifications',
    bookingLocks: 'booking_locks',
    bookingCounters: 'booking_counters',
    holidays: 'holidays',
    settings: 'clinic_settings',
    settingsDocId: 'main',
    auditLogs: 'audit_logs',
    serviceAuthorizationHistory: `${CLINICS_COLLECTION_PATH}/${LEGACY_DEFAULT_CLINIC_SLUG}/service_authorization_history`,
    publicProfile: `${CLINICS_COLLECTION_PATH}/${LEGACY_DEFAULT_CLINIC_SLUG}/public_profile`,
    privateBilling: `${CLINICS_COLLECTION_PATH}/${LEGACY_DEFAULT_CLINIC_SLUG}/private_billing`,
  };
}

function buildTenantScopedPaths(clinicId: string): ClinicCollectionPaths {
  const base = `${CLINICS_COLLECTION_PATH}/${clinicId}`;
  return {
    clinicId,
    isLegacyRoot: false,
    doctors: `${base}/doctors`,
    schedules: `${base}/schedules`,
    dailySlots: `${base}/daily_slots`,
    appointments: `${base}/appointments`,
    bookingLookups: `${base}/booking_lookups`,
    bookingVerifications: `${base}/booking_verifications`,
    bookingLocks: `${base}/booking_locks`,
    bookingCounters: `${base}/booking_counters`,
    holidays: `${base}/holidays`,
    settings: `${base}/settings`,
    settingsDocId: 'main',
    auditLogs: `${base}/audit_logs`,
    serviceAuthorizationHistory: `${base}/service_authorization_history`,
    publicProfile: `${base}/public_profile`,
    privateBilling: `${base}/private_billing`,
  };
}

/**
 * Returns a Firestore CollectionReference bound strictly to the resolved clinic path.
 */
export function getClinicCollectionRef<T = DocumentData>(
  db: Firestore,
  clinic: ClinicPathInput,
  key: ClinicCollectionKey
): CollectionReference<T> {
  const paths = resolveClinicCollectionPaths(clinic);
  return collection(db, paths[key]) as CollectionReference<T>;
}

/**
 * Returns a Firestore DocumentReference bound strictly to the resolved clinic path.
 */
export function getClinicDocRef<T = DocumentData>(
  db: Firestore,
  clinic: ClinicPathInput,
  key: ClinicCollectionKey,
  docId: string
): DocumentReference<T> {
  const trimmedId = docId.trim();
  if (!trimmedId || trimmedId.includes('/')) {
    throw new Error(`Invalid document ID for collection "${key}".`);
  }
  const paths = resolveClinicCollectionPaths(clinic);
  return doc(db, paths[key], trimmedId) as DocumentReference<T>;
}

import type { Clinic, ClinicSettings, Language } from '../types';
import { CLINIC_INFO, WEEKDAYS_BN, WEEKDAYS_EN } from './clinicData';

export const LEGACY_DEFAULT_CLINIC_SLUG = 'suraksha';
export const DEFAULT_CLINIC_PRIMARY_COLOR = '#0B3B66';
export const DEFAULT_CLINIC_ACCENT_COLOR = '#0E4D85';
export const DEFAULT_CLINIC_SURFACE_COLOR = '#F4F8FC';
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Normalizes a candidate clinic slug from a URL path or input.
 * Returns null if the slug is malformed so invalid routes fail cleanly.
 */
export function normalizeClinicSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (!SLUG_PATTERN.test(normalized)) return null;
  return normalized;
}

/**
 * Phase 1 local clinic registry.
 *
 * IMPORTANT:
 * - "suraksha" preserves the existing live clinic's real data & root-collection behaviour.
 * - "suniti" is an intentionally empty real clinic configuration (no invented doctors,
 *   schedules, patients, appointments, phone numbers, or addresses).
 * - In Phase 2, the ClinicRegistryAdapter below swaps in Firestore `/clinics` and
 *   `/clinic_domains` lookups so new clinics are added without changing source code.
 */
const INITIAL_CLINIC_CONFIGS: readonly Clinic[] = [
  {
    clinicId: 'suraksha',
    slug: 'suraksha',
    name: CLINIC_INFO.clinicName,
    nameBn: CLINIC_INFO.clinicNameBn,
    shortName: 'Surokkha Clinic',
    shortNameBn: 'সুরক্ষা ক্লিনিক',
    status: 'active',
    isLegacyRoot: true,
    branding: {
      primaryColor: DEFAULT_CLINIC_PRIMARY_COLOR,
      accentColor: DEFAULT_CLINIC_ACCENT_COLOR,
      surfaceColor: DEFAULT_CLINIC_SURFACE_COLOR,
    },
    address: CLINIC_INFO.address,
    addressBn: CLINIC_INFO.addressBn,
    phone: CLINIC_INFO.appointmentPhone,
    medicinePhone: CLINIC_INFO.medicinePhone,
    openingHours: CLINIC_INFO.hours,
    openingHoursBn: CLINIC_INFO.hours,
    weeklyClosedDays: [0],
    notices: [],
    bookingPrefix: 'SRK',
    publicBookingUrl: CLINIC_INFO.publicBookingUrl || undefined,
    timezone: DEFAULT_TIMEZONE,
  },
  {
    clinicId: 'suniti',
    slug: 'suniti',
    name: 'Suniti Polyclinic',
    nameBn: 'সুনীতি পলিক্লিনিক',
    shortName: 'Suniti Polyclinic',
    shortNameBn: 'সুনীতি পলিক্লিনিক',
    status: 'active',
    isLegacyRoot: false,
    branding: {
      primaryColor: DEFAULT_CLINIC_PRIMARY_COLOR,
      accentColor: DEFAULT_CLINIC_ACCENT_COLOR,
      surfaceColor: DEFAULT_CLINIC_SURFACE_COLOR,
    },
    address: '',
    addressBn: '',
    phone: '',
    openingHours: '',
    openingHoursBn: '',
    weeklyClosedDays: [],
    notices: [],
    bookingPrefix: 'SUN',
    timezone: DEFAULT_TIMEZONE,
  },
];

/**
 * Abstraction layer for resolving clinics.
 * Phase 1 uses the read-only local configuration above without writing to Firestore.
 * Phase 2 will supply a Firestore-backed adapter reading `/clinics` and `/clinic_domains`.
 */
export interface ClinicRegistryAdapter {
  resolveBySlug(slug: string): Promise<Clinic | null>;
  resolveByHostname(hostname: string): Promise<Clinic | null>;
  getById(clinicId: string): Promise<Clinic | null>;
  listAll(): Promise<readonly Clinic[]>;
}

function cloneClinic(clinic: Clinic): Clinic {
  return {
    ...clinic,
    branding: { ...clinic.branding },
    weeklyClosedDays: [...clinic.weeklyClosedDays],
    notices: clinic.notices.map((n) => ({ ...n })),
  };
}

export function resolveClinicSyncBySlug(rawSlug: string | null | undefined): Clinic | null {
  const slug = normalizeClinicSlug(rawSlug);
  if (!slug) return null;
  const match = INITIAL_CLINIC_CONFIGS.find((c) => c.slug === slug);
  return match ? cloneClinic(match) : null;
}

export function isLegacySurakshaClinic(clinic: Clinic | null | undefined): boolean {
  return Boolean(
    clinic &&
      clinic.isLegacyRoot === true &&
      clinic.clinicId === LEGACY_DEFAULT_CLINIC_SLUG &&
      clinic.slug === LEGACY_DEFAULT_CLINIC_SLUG
  );
}

export const localConfigClinicRegistry: ClinicRegistryAdapter = {
  async resolveBySlug(rawSlug: string): Promise<Clinic | null> {
    return resolveClinicSyncBySlug(rawSlug);
  },

  async resolveByHostname(_hostname: string): Promise<Clinic | null> {
    // Custom subdomain resolution is activated in Phase 2 via `/clinic_domains/{hostname}`.
    return null;
  },

  async getById(clinicId: string): Promise<Clinic | null> {
    const match = INITIAL_CLINIC_CONFIGS.find((c) => c.clinicId === clinicId);
    return match ? cloneClinic(match) : null;
  },

  async listAll(): Promise<readonly Clinic[]> {
    return INITIAL_CLINIC_CONFIGS.map(cloneClinic);
  },
};

export function getLegacyRootClinic(): Clinic {
  const match = INITIAL_CLINIC_CONFIGS.find((c) => c.slug === LEGACY_DEFAULT_CLINIC_SLUG);
  if (!match) {
    throw new Error('Legacy root clinic configuration is missing.');
  }
  return cloneClinic(match);
}

/**
 * Overlays live Firestore `clinic_settings/main` values onto the legacy root clinic
 * configuration without mutating Firestore or leaking values to other clinics.
 */
export function applyLegacyClinicSettings(
  clinic: Clinic,
  settings: ClinicSettings | null
): Clinic {
  if (!clinic.isLegacyRoot || !settings) {
    return clinic;
  }

  return {
    ...clinic,
    name: settings.clinicName || clinic.name,
    nameBn: settings.clinicNameBn || clinic.nameBn,
    address: settings.address || clinic.address,
    addressBn: settings.addressBn || clinic.addressBn,
    phone: settings.appointmentPhone || clinic.phone,
    medicinePhone: settings.medicinePhone || clinic.medicinePhone,
    openingHours: settings.hours || clinic.openingHours,
    openingHoursBn: settings.hours || clinic.openingHoursBn,
    publicBookingUrl: settings.publicBookingUrl || clinic.publicBookingUrl,
  };
}

export function formatWeeklyClosedDays(closedDays: number[], lang: Language): string {
  if (!closedDays.length) return '';
  const names = lang === 'bn' ? WEEKDAYS_BN : WEEKDAYS_EN;
  const labels = closedDays
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .map((d) => names[d]);
  if (!labels.length) return '';
  return lang === 'bn'
    ? `সাপ্তাহিক ছুটি: ${labels.join(', ')}`
    : `Closed: ${labels.join(', ')}`;
}

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export function sanitizeHexColor(value: string | undefined, fallback: string): string {
  if (value && HEX_COLOR_PATTERN.test(value.trim())) {
    return value.trim();
  }
  return fallback;
}

export function buildClinicCssVariables(clinic: Clinic): Record<string, string> {
  return {
    '--clinic-primary': sanitizeHexColor(
      clinic.branding.primaryColor,
      DEFAULT_CLINIC_PRIMARY_COLOR
    ),
    '--clinic-accent': sanitizeHexColor(
      clinic.branding.accentColor,
      DEFAULT_CLINIC_ACCENT_COLOR
    ),
    '--clinic-surface': sanitizeHexColor(
      clinic.branding.surfaceColor,
      DEFAULT_CLINIC_SURFACE_COLOR
    ),
  };
}

export function isClinicNoticeActive(
  notice: Clinic['notices'][number],
  todayIso: string
): boolean {
  if (!notice.isActive) return false;
  if (notice.startsAt && todayIso < notice.startsAt) return false;
  if (notice.endsAt && todayIso > notice.endsAt) return false;
  return true;
}

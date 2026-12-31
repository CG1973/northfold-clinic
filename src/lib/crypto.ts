const LEGACY_SURAKSHA_CLINIC_ID = 'suraksha';
const SAFE_PREFIX_PATTERN = /^[A-Z0-9]{2,6}$/;
const SAFE_CLINIC_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

function normalizeOptionalTenantClinicId(clinicId?: string): string | null {
  if (!clinicId) return null;
  const normalized = clinicId.trim().toLowerCase();
  if (!normalized || normalized === LEGACY_SURAKSHA_CLINIC_ID) {
    return null;
  }
  if (!SAFE_CLINIC_ID_PATTERN.test(normalized)) {
    throw new Error(`Invalid clinicId for hash scoping: "${clinicId}".`);
  }
  return normalized;
}

export function normalizeBookingPrefix(rawPrefix?: string): string {
  const cleaned = (rawPrefix || 'SRK').trim().toUpperCase();
  if (!SAFE_PREFIX_PATTERN.test(cleaned)) {
    throw new Error(`Invalid booking prefix: "${rawPrefix || ''}".`);
  }
  return cleaned;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function buildLookupHash(
  confirmationId: string,
  phone10: string,
  clinicId?: string
): Promise<string> {
  const tenantId = normalizeOptionalTenantClinicId(clinicId);
  const base = `${confirmationId.trim().toUpperCase()}:${phone10.trim()}`;
  return sha256Hex(tenantId ? `clinic:${tenantId}:${base}` : base);
}

export async function buildLockHash(
  doctorId: string,
  sessionId: string,
  appointmentDate: string,
  phone10: string,
  clinicId?: string
): Promise<string> {
  const tenantId = normalizeOptionalTenantClinicId(clinicId);
  const base = `${doctorId}:${sessionId}:${appointmentDate}:${phone10.trim()}`;
  return sha256Hex(tenantId ? `lock:clinic:${tenantId}:${base}` : `lock:${base}`);
}

export function generateVerifyToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildVerifyHash(
  token: string,
  clinicId?: string
): Promise<string> {
  const tenantId = normalizeOptionalTenantClinicId(clinicId);
  const normalizedToken = token.trim().toLowerCase();
  return sha256Hex(
    tenantId
      ? `verify:clinic:${tenantId}:${normalizedToken}`
      : `verify:${normalizedToken}`
  );
}

export function generateConfirmationId(dateStr: string, prefix = 'SRK'): string {
  const normalizedPrefix = normalizeBookingPrefix(prefix);
  const compact = dateStr.replace(/-/g, '').slice(2);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `${normalizedPrefix}-${compact}-${suffix}`;
}

export function generateSafeId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${Date.now()}_${hex}`;
}

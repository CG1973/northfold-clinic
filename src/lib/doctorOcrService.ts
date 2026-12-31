import type { Doctor } from '../types';
import type {
  DoctorPhotoImportDraft,
  OcrFieldConfidence,
} from './saasServiceInterfaces';

export const ALLOWED_DOCTOR_PHOTO_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/bmp',
  'image/gif',
] as const;

export const ALLOWED_DOCTOR_PDF_TYPES = ['application/pdf'] as const;

export const MAX_DOCTOR_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB per image
export const MAX_DOCTOR_PDF_BYTES = 25 * 1024 * 1024; // 25 MB per PDF

export type ImportFieldKey =
  | 'name'
  | 'qualifications'
  | 'specialty'
  | 'weekdays'
  | 'visitingDates'
  | 'visitingHours'
  | 'chamberTimings'
  | 'consultationFee'
  | 'maxCapacity'
  | 'additionalInfo';

export interface FieldUncertaintyMeta {
  confidence: OcrFieldConfidence;
  reason: string;
}

export interface ParsedDoctorOcrResult {
  draft: DoctorPhotoImportDraft;
  fieldMeta: Record<ImportFieldKey, FieldUncertaintyMeta>;
}

export interface DuplicateDoctorMatch {
  doctorId: string;
  name: string;
  qualifications: string;
  reason: string;
  source?: 'existing' | 'batch';
}

export interface OcrProgressUpdate {
  stage: string;
  progress: number; // 0..100
}

export function isPdfFile(file: Pick<File, 'type' | 'name'>): boolean {
  return (
    file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  );
}

export function validateDoctorPhotoFile(file: File): string | null {
  if (!file) {
    return 'Please select an image file.';
  }
  const typeOk = ALLOWED_DOCTOR_PHOTO_TYPES.includes(
    file.type as (typeof ALLOWED_DOCTOR_PHOTO_TYPES)[number]
  );
  const extOk = /\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name);
  if (!typeOk && !extOk) {
    return 'Unsupported file type. Please upload a JPG, PNG, WebP, BMP, or GIF image.';
  }
  if (file.size === 0) {
    return 'The selected image file is empty.';
  }
  if (file.size > MAX_DOCTOR_PHOTO_BYTES) {
    return 'Image is too large (maximum 10 MB). Please upload a smaller photo.';
  }
  return null;
}

export function validateDoctorImportFile(file: File): string | null {
  if (!file) {
    return 'Please select an image or PDF file.';
  }
  if (isPdfFile(file)) {
    if (file.size === 0) {
      return `PDF file "${file.name}" is empty.`;
    }
    if (file.size > MAX_DOCTOR_PDF_BYTES) {
      return `PDF file "${file.name}" is too large (maximum 25 MB).`;
    }
    return null;
  }
  return validateDoctorPhotoFile(file);
}

const WEEKDAY_PATTERNS: Array<{ day: number; regex: RegExp }> = [
  { day: 0, regex: /\b(sun(?:day)?s?)\b/i },
  { day: 1, regex: /\b(mon(?:day)?s?)\b/i },
  { day: 2, regex: /\b(tue(?:s|sday)?s?)\b/i },
  { day: 3, regex: /\b(wed(?:nesday)?s?)\b/i },
  { day: 4, regex: /\b(thu(?:r|rs|rsday)?s?)\b/i },
  { day: 5, regex: /\b(fri(?:day)?s?)\b/i },
  { day: 6, regex: /\b(sat(?:urday)?s?)\b/i },
];

const WEEKDAY_TOKEN_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const SPECIALTY_KEYWORDS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Endocrinologist', regex: /\bendocrinolog(?:ist|y)\b/i },
  { label: 'Cardiologist', regex: /\bcardiolog(?:ist|y)\b/i },
  { label: 'Dermatologist', regex: /\bdermatolog(?:ist|y)\b|\bskin\s*specialist\b/i },
  { label: 'Nephrologist', regex: /\bnephrolog(?:ist|y)\b|\bkidney\s*specialist\b/i },
  { label: 'Neuropsychiatrist', regex: /\bneuropsychiatr(?:ist|y)\b/i },
  { label: 'Neurologist', regex: /\bneurolog(?:ist|y)\b/i },
  { label: 'Psychiatrist', regex: /\bpsychiatr(?:ist|y)\b/i },
  {
    label: 'Orthopaedic Surgeon',
    regex: /\borthop(?:aedic|edic)\s*(?:surgeon|specialist)?\b/i,
  },
  {
    label: 'Pediatrician',
    regex: /\bp(?:a)?ediatric(?:ian|s)?\b|\bchild\s*specialist\b/i,
  },
  {
    label: 'Gynaecologist',
    regex: /\bgyn(?:a)?ecolog(?:ist|y)\b|\bobstetric(?:ian|s)?\b/i,
  },
  {
    label: 'Chest Specialist',
    regex: /\bchest\s*(?:specialist|medicine)\b|\bpulmonolog(?:ist|y)\b/i,
  },
  { label: 'Gastroenterologist', regex: /\bgastroenterolog(?:ist|y)\b/i },
  { label: 'Ophthalmologist', regex: /\bophthalmolog(?:ist|y)\b|\beye\s*specialist\b/i },
  { label: 'ENT Specialist', regex: /\bent\s*(?:specialist|surgeon)?\b/i },
  { label: 'Diabetologist', regex: /\bdiabetolog(?:ist|y)\b/i },
  { label: 'Dentist', regex: /\bdental\s*surgeon\b|\bdentist\b/i },
  { label: 'Urologist', regex: /\burolog(?:ist|y)\b/i },
  { label: 'Oncologist', regex: /\boncolog(?:ist|y)\b/i },
  { label: 'Rheumatologist', regex: /\brheumatolog(?:ist|y)\b/i },
  { label: 'General Physician', regex: /\bgeneral\s*physician\b/i },
  { label: 'Physician', regex: /\bphysician\b|\bmedicine\s*specialist\b/i },
  { label: 'Surgeon', regex: /\bgeneral\s*surgeon\b|\bsurgeon\b/i },
];

const DEGREE_REGEX =
  /\b(M\.?\s*B\.?\s*B\.?\s*S\.?(?:\s*\(Hons\.?\))?|M\.?\s*D\.?(?:\s*\([^)]+\))?|M\.?\s*S\.?(?:\s*\([^)]+\))?|D\.?\s*M\.?(?:\s*\([^)]+\))?|M\.?\s*Ch\.?(?:\s*\([^)]+\))?|D\.?\s*N\.?\s*B\.?|M\.?\s*R\.?\s*C\.?\s*P\.?|F\.?\s*R\.?\s*C\.?\s*S\.?|F\.?\s*C\.?\s*P\.?\s*S\.?|B\.?\s*D\.?\s*S\.?|M\.?\s*D\.?\s*S\.?|D\.?\s*G\.?\s*O\.?|D\.?\s*C\.?\s*H\.?|D\.?\s*L\.?\s*O\.?|D\.?\s*O\.?\s*M\.?\s*S\.?|D\.?\s*T\.?\s*C\.?\s*D\.?|D\.?\s*V\.?\s*D\.?|Ph\.?\s*D\.?|B\.?\s*H\.?\s*M\.?\s*S\.?|B\.?\s*A\.?\s*M\.?\s*S\.?|F\.?\s*I\.?\s*C\.?\s*P\.?)\b/gi;

const TIME_RANGE_REGEX =
  /\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\s*(?:[-–—to]+\s*\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)?/gi;

const DATE_REGEXES = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?\b/gi,
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi,
];

const FEE_REGEX =
  /(?:(?:consult(?:ation)?\s*)?(?:fees?|charge|visit)\s*[:=-]?\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})(?:\/-)?|(?:rs\.?|inr|₹)\s*(\d{2,5})(?:\/-)?)/i;

/**
 * Matches ONLY explicitly printed maximum patient capacity / serial limits.
 * Never infers capacity from fees, room numbers, dates, or phone numbers.
 */
function isValidExplicitCapacity(raw: string): boolean {
  const num = Number(raw);
  return Number.isInteger(num) && num >= 1 && num <= 300;
}

export function extractExplicitMaxCapacity(text: string): string {
  // Check capacity phrases explicitly mentioning limit/max/capacity/patients
  const strictMatches = [
    /\b(?:max(?:imum)?\s*(?:patients?|pts?|serials?|cap(?:acity)?|limit)?|patient\s*(?:limit|cap(?:acity)?)|serial\s*limit|capacity|limit)\s*[:=-]?\s*(\d{1,3})(?:\s*(?:patients?|pts?|serials?|\/\s*(?:day|session)))?\b/i,
    /\bup\s*to\s*(\d{1,3})\s*(?:patients?|pts?|serials?)\b/i,
    /\b(\d{1,3})\s*(?:patients?|pts?|serials?)\s*(?:max(?:imum)?|limit|per\s*(?:day|session))\b/i,
  ];
  for (const re of strictMatches) {
    const m = text.match(re);
    if (m && m[1] && isValidExplicitCapacity(m[1])) {
      return m[1];
    }
  }
  return '';
}

export function extractTimeRangesFromText(text: string): string[] {
  const matches: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(TIME_RANGE_REGEX.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const val = m[0].replace(/\s+/g, ' ').trim();
    const key = val.toLowerCase();
    if (val && !seen.has(key)) {
      seen.add(key);
      matches.push(val);
    }
  }
  return matches;
}

function stripLeadingListPrefix(line: string): string {
  return line
    .replace(/^\s*(?:\(?\d{1,3}\)?[.):-]|\u2022|\*|-)\s+/, '')
    .trim();
}

function confidenceFromScore(
  hasValue: boolean,
  ocrScore: number,
  thresholdHigh = 80
): OcrFieldConfidence {
  if (!hasValue) return 'missing';
  if (ocrScore >= thresholdHigh) return 'high';
  if (ocrScore >= 55) return 'medium';
  return 'low';
}

function extractWeekdays(text: string): number[] {
  const days = new Set<number>();

  // Handle "daily except Sunday" / "everyday"
  if (/\b(?:daily|every\s*day)\b/i.test(text)) {
    for (let i = 0; i <= 6; i += 1) days.add(i);
    const exceptMatch = text.match(/except\s+(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)/i);
    if (exceptMatch) {
      const exDay = WEEKDAY_TOKEN_MAP[exceptMatch[1].toLowerCase()];
      if (exDay !== undefined) days.delete(exDay);
    }
    return Array.from(days).sort((a, b) => a - b);
  }

  // Handle ranges like "Mon - Sat" or "Monday to Friday"
  const rangeRegex =
    /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\s*(?:[-–—]|to)\s*(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/gi;
  let rangeMatch: RegExpExecArray | null;
  while ((rangeMatch = rangeRegex.exec(text)) !== null) {
    const start = WEEKDAY_TOKEN_MAP[rangeMatch[1].toLowerCase()];
    const end = WEEKDAY_TOKEN_MAP[rangeMatch[2].toLowerCase()];
    if (start !== undefined && end !== undefined) {
      let cur = start;
      for (let i = 0; i < 7; i += 1) {
        days.add(cur);
        if (cur === end) break;
        cur = (cur + 1) % 7;
      }
    }
  }

  for (const { day, regex } of WEEKDAY_PATTERNS) {
    if (regex.test(text)) days.add(day);
  }

  return Array.from(days).sort((a, b) => a - b);
}

/**
 * Pure local parser that extracts ONLY explicitly readable fields from OCR text.
 * Never fabricates missing degrees, specialties, weekdays, dates, timings, or fees.
 */
export function parseDoctorOcrText(
  clinicId: string,
  rawText: string,
  sourceFileName: string,
  averageConfidence = 0
): ParsedDoctorOcrResult {
  const cleanLines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 2);

  const normalizedText = cleanLines.join('\n');
  const consumedLineIndexes = new Set<number>();

  // 1. Doctor full name (strip leading numbering like "1. " or "12) " and pipe delimiters)
  let name = '';
  let nameLineIdx = -1;
  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = stripLeadingListPrefix(cleanLines[i]);
    const drMatch = line.match(
      /(?:^|[|\t]\s*|\b)((?:Prof\.?\s*)?\(?Dr\.?\)?\s+[A-Za-z][A-Za-z.\s'-]{1,70})/i
    );
    if (drMatch) {
      let candidate = drMatch[1].trim();
      // Cut off degrees, pipes, tabs, fees, or parenthetical tags accidentally captured on same line
      candidate = candidate
        .split(
          /[,|\t]|(?:\s+(?:M\.?B\.?B\.?S|M\.?D|M\.?S|D\.?M|M\.?Ch|B\.?D\.?S|M\.?D\.?S|D\.?N\.?B|F\.?R\.?C\.?S|M\.?R\.?C\.?P|D\.?G\.?O|D\.?C\.?H|B\.?H\.?M\.?S|B\.?A\.?M\.?S|Ph\.?D|Fee|Rs\.?|INR|Max|Limit)\b)|\s{2,}/i
        )[0]
        .trim();
      if (candidate.length >= 4) {
        name = candidate.replace(/[.;:,-]+$/, '').trim();
        nameLineIdx = i;
        break;
      }
    }
  }

  // 2. Medical degrees & qualifications
  const degreeMatches: string[] = [];
  const degreeSeen = new Set<string>();
  let dMatch: RegExpExecArray | null;
  const degRe = new RegExp(DEGREE_REGEX.source, 'gi');
  while ((dMatch = degRe.exec(normalizedText)) !== null) {
    const token = dMatch[0].replace(/\s+/g, ' ').trim();
    const key = token.replace(/[\s.]/g, '').toUpperCase();
    if (!degreeSeen.has(key)) {
      degreeSeen.add(key);
      degreeMatches.push(token);
    }
  }
  const qualifications = degreeMatches.join(', ');

  // 3. Specialization (only when explicitly matched)
  let specialty = '';
  for (const spec of SPECIALTY_KEYWORDS) {
    if (spec.regex.test(normalizedText)) {
      specialty = spec.label;
      break;
    }
  }

  // 4. Visiting weekdays
  const weekdays = extractWeekdays(normalizedText);

  // 5. Explicit visiting dates (if mentioned)
  const dateSet = new Set<string>();
  for (const regex of DATE_REGEXES) {
    const re = new RegExp(regex.source, regex.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(normalizedText)) !== null) {
      dateSet.add(m[0].trim());
    }
  }
  const visitingDates = Array.from(dateSet);

  // 6. Chamber visiting times / sessions & overall visiting hours
  const timingSet = new Set<string>();
  const rawHourRanges: string[] = [];
  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = cleanLines[i];
    // For single-line pipe/tab table rows, extract only the timing cells instead of whole row
    const segments = /[|\t]/.test(line)
      ? line.split(/[|\t]/).map((s) => s.trim()).filter(Boolean)
      : [line];
    let matchedLine = false;
    for (const seg of segments) {
      const segRanges = extractTimeRangesFromText(seg);
      if (segRanges.length > 0) {
        for (const r of segRanges) {
          if (!rawHourRanges.includes(r)) rawHourRanges.push(r);
        }
        timingSet.add(seg);
        matchedLine = true;
      }
    }
    if (matchedLine && !/[|\t]/.test(line)) {
      consumedLineIndexes.add(i);
    }
  }
  const chamberTimings = Array.from(timingSet);
  const visitingHours = rawHourRanges.join('; ');

  // 7. Consultation fee (only when explicitly mentioned)
  let consultationFee = '';
  const feeMatch = normalizedText.match(FEE_REGEX);
  if (feeMatch) {
    const amount = feeMatch[1] || feeMatch[2];
    if (amount) consultationFee = amount;
  }

  // 8. Maximum patient capacity (ONLY when explicitly printed)
  const maxCapacity = extractExplicitMaxCapacity(normalizedText);

  // 9. Additional readable professional information (unconsumed lines)
  if (nameLineIdx >= 0) {
    const nameLine = cleanLines[nameLineIdx];
    const remainder = nameLine.replace(name, '').replace(/^[,|:\s-]+/, '').trim();
    if (!remainder || remainder.length < 4) {
      consumedLineIndexes.add(nameLineIdx);
    }
  }

  const additionalLines: string[] = [];
  for (let i = 0; i < cleanLines.length; i += 1) {
    if (consumedLineIndexes.has(i)) continue;
    const line = cleanLines[i];
    if (/[|\t]/.test(line)) continue; // Avoid duplicating full structured table row as extra info
    // Skip lines that are purely a repeated degree list
    if (
      qualifications &&
      line.replace(/[.,\s]/g, '').toLowerCase() ===
        qualifications.replace(/[.,\s]/g, '').toLowerCase()
    ) {
      continue;
    }
    additionalLines.push(line);
  }
  const additionalInfo = additionalLines.slice(0, 6).join('\n');

  const safeScore = Math.max(0, Math.min(100, Math.round(averageConfidence)));

  const buildMeta = (
    hasValue: boolean,
    label: string,
    extraLow = false
  ): FieldUncertaintyMeta => {
    if (!hasValue) {
      return {
        confidence: 'missing',
        reason: `Not clearly detected in document — enter ${label} manually if applicable.`,
      };
    }
    if (extraLow || safeScore < 55) {
      return {
        confidence: 'low',
        reason: `Low OCR confidence (${safeScore}%) — verify carefully against the original document.`,
      };
    }
    if (safeScore < 80) {
      return {
        confidence: 'medium',
        reason: `Moderate OCR confidence (${safeScore}%) — please double-check spelling.`,
      };
    }
    return {
      confidence: 'high',
      reason: `Detected cleanly (${safeScore}% confidence).`,
    };
  };

  return {
    draft: {
      clinicId,
      name,
      qualifications,
      specialty,
      weekdays,
      visitingDates,
      visitingHours,
      chamberTimings,
      consultationFee,
      maxCapacity,
      additionalInfo,
      rawOcrText: normalizedText,
      averageConfidence: safeScore,
      sourceFileName,
      importedAt: new Date().toISOString(),
    },
    fieldMeta: {
      name: buildMeta(Boolean(name), 'doctor full name', name.length > 0 && name.length < 7),
      qualifications: buildMeta(Boolean(qualifications), 'qualifications'),
      specialty: buildMeta(Boolean(specialty), 'specialization'),
      weekdays: buildMeta(weekdays.length > 0, 'visiting weekdays'),
      visitingDates: buildMeta(visitingDates.length > 0, 'explicit visiting dates'),
      visitingHours: buildMeta(Boolean(visitingHours), 'visiting hours'),
      chamberTimings: buildMeta(chamberTimings.length > 0, 'session timings'),
      consultationFee: buildMeta(Boolean(consultationFee), 'consultation fee'),
      maxCapacity: buildMeta(Boolean(maxCapacity), 'maximum patient capacity'),
      additionalInfo: buildMeta(Boolean(additionalInfo), 'additional professional details'),
    },
  };
}

function normalizeDoctorNameForComparison(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(prof|professor|dr|doctor|retd|retired)\b\.?/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks for potential duplicates strictly inside the active clinic's doctor list.
 * Returns review warnings only — never deletes or overwrites records.
 */
export function findPotentialDuplicateDoctors(
  candidateName: string,
  existingDoctors: Doctor[]
): DuplicateDoctorMatch[] {
  const normCandidate = normalizeDoctorNameForComparison(candidateName);
  if (normCandidate.length < 3) return [];
  const candidateTokens = new Set(normCandidate.split(' ').filter((t) => t.length >= 2));

  const matches: DuplicateDoctorMatch[] = [];
  for (const doc of existingDoctors) {
    const normExisting = normalizeDoctorNameForComparison(doc.name);
    if (!normExisting) continue;

    if (normExisting === normCandidate) {
      matches.push({
        doctorId: doc.doctorId,
        name: doc.name,
        qualifications: doc.qualifications,
        reason: 'Exact name match with an existing doctor in this clinic.',
      });
      continue;
    }

    const existingTokens = normExisting.split(' ').filter((t) => t.length >= 2);
    const shared = existingTokens.filter((t) => candidateTokens.has(t));
    if (shared.length >= 2 && shared.length >= Math.min(existingTokens.length, candidateTokens.size)) {
      matches.push({
        doctorId: doc.doctorId,
        name: doc.name,
        qualifications: doc.qualifications,
        reason: 'Very similar name found in this clinic directory.',
      });
    }
  }

  return matches;
}

/**
 * Optional grayscale + gentle contrast enhancement in the browser for clearer OCR.
 * Falls back cleanly to the original File if Canvas APIs are unavailable.
 */
async function preprocessImageForOcr(file: File): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 2000;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      // Luminance grayscale + mild contrast stretch
      const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const enhanced = Math.max(0, Math.min(255, (gray - 128) * 1.25 + 128));
      data[i] = enhanced;
      data[i + 1] = enhanced;
      data[i + 2] = enhanced;
    }
    ctx.putImageData(imageData, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png')
    );
    return blob || file;
  } catch {
    return file;
  }
}

export interface RunLocalOcrOptions {
  clinicId: string;
  file: File;
  onProgress?: (update: OcrProgressUpdate) => void;
  signal?: AbortSignal;
}

/**
 * Runs 100% free, local browser OCR using Tesseract.js.
 * No paid APIs, no Gemini API calls, no server image uploads.
 */
export async function runLocalDoctorPhotoOcr({
  clinicId,
  file,
  onProgress,
  signal,
}: RunLocalOcrOptions): Promise<ParsedDoctorOcrResult> {
  const validationError = validateDoctorPhotoFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  onProgress?.({ stage: 'Preparing image locally...', progress: 8 });
  const preparedBlob = await preprocessImageForOcr(file);
  if (signal?.aborted) {
    throw new Error('OCR cancelled.');
  }

  onProgress?.({ stage: 'Loading local OCR engine (Tesseract.js)...', progress: 18 });
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (signal?.aborted) return;
      if (typeof m.progress === 'number') {
        const pct = Math.min(98, Math.max(20, Math.round(20 + m.progress * 76)));
        onProgress?.({
          stage: m.status === 'recognizing text' ? 'Reading text from image...' : 'Loading OCR model...',
          progress: pct,
        });
      }
    },
  });

  const abortHandler = () => {
    void worker.terminate();
  };
  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    if (signal?.aborted) {
      throw new Error('OCR cancelled.');
    }
    const result = await worker.recognize(preparedBlob);
    if (signal?.aborted) {
      throw new Error('OCR cancelled.');
    }
    onProgress?.({ stage: 'Extracting doctor details...', progress: 100 });
    return parseDoctorOcrText(
      clinicId,
      result.data.text || '',
      file.name,
      result.data.confidence || 0
    );
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    await worker.terminate();
  }
}

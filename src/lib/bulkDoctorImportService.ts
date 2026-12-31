import type { Doctor } from '../types';
import {
  findPotentialDuplicateDoctors,
  isPdfFile,
  parseDoctorOcrText,
  validateDoctorImportFile,
  type DuplicateDoctorMatch,
  type FieldUncertaintyMeta,
  type ImportFieldKey,
  type OcrProgressUpdate,
} from './doctorOcrService';
import type { DoctorPhotoImportDraft } from './saasServiceInterfaces';

export const MAX_PDF_PAGES_TO_SCAN = 100;

export interface LayoutTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BulkDoctorCandidate {
  draftId: string;
  draft: DoctorPhotoImportDraft;
  fieldMeta: Record<ImportFieldKey, FieldUncertaintyMeta>;
  duplicateMatches: DuplicateDoctorMatch[];
  missingCriticalFields: ImportFieldKey[];
  uncertainFields: ImportFieldKey[];
  needsReview: boolean;
}

export interface SourceDocumentText {
  sourceFileName: string;
  sourcePage?: number;
  extractionSource: 'pdf_text' | 'ocr';
  averageConfidence: number;
  rawText: string;
}

export interface BulkDoctorImportResult {
  clinicId: string;
  candidates: BulkDoctorCandidate[];
  sourceTexts: SourceDocumentText[];
  warnings: string[];
  totalFilesProcessed: number;
  totalPagesProcessed: number;
}

interface PdfTableColumnMap {
  name?: number;
  qualifications?: number;
  specialty?: number;
  days?: number;
  dates?: number;
  hours?: number;
  fee?: number;
  capacity?: number;
}

function makeDraftId(clinicId: string, page: number | undefined, index: number): string {
  const pageTag = page ? `p${page}` : 'img';
  const rand = Math.random().toString(36).slice(2, 8);
  return `imp-${clinicId}-${pageTag}-${index + 1}-${rand}`;
}

/**
 * Checks if a line is a strong doctor entry heading (e.g. "1. Dr. A. Sen", "Prof. Dr. B. Roy").
 * Rejects inline references like "Formerly Dr. ..." or "Referred by Dr. ...".
 */
export function isDoctorEntryStartLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 5) return false;
  if (
    /^(?:formerly|ref(?:erred)?\s*by|opp(?:osite)?|near|assisted\s*by|under|c\/o|care\s*of|next\s*to)\b/i.test(
      trimmed
    )
  ) {
    return false;
  }
  const stripped = trimmed.replace(/^\s*(?:\(?\d{1,3}\)?[.):-]|\u2022|\*|-)\s+/, '');
  return /^(?:Prof\.?\s*Dr\.?|Prof\.?|Dr\.?|Doctor)\s+[A-Za-z]/i.test(stripped);
}

/**
 * Checks if a line looks like a table header row with doctor directory columns.
 */
function detectTableHeaderMap(line: string): PdfTableColumnMap | null {
  const hasDelim = /[|\t]/.test(line) || /\s{2,}/.test(line);
  if (!hasDelim) return null;
  const cells = splitRowCells(line);
  if (cells.length < 3) return null;

  const map: PdfTableColumnMap = {};
  let hits = 0;

  cells.forEach((rawCell, idx) => {
    const cell = rawCell.toLowerCase().trim();
    if (/^(?:doctor(?:\s*name)?|dr\.?\s*name|name|physician)$/.test(cell)) {
      map.name = idx;
      hits += 1;
    } else if (/degree|qualif|education/.test(cell)) {
      map.qualifications = idx;
      hits += 1;
    } else if (/special|dept|department|branch/.test(cell)) {
      map.specialty = idx;
      hits += 1;
    } else if (/^(?:visiting\s*)?days?|weekday|schedule\s*days/.test(cell)) {
      map.days = idx;
      hits += 1;
    } else if (/^(?:chamber\s*)?dates?$/.test(cell)) {
      map.dates = idx;
      hits += 1;
    } else if (/time|hour|session|timing/.test(cell)) {
      map.hours = idx;
      hits += 1;
    } else if (/fee|charge|rate|rs|inr/.test(cell)) {
      map.fee = idx;
      hits += 1;
    } else if (/max|cap|limit|serial|patient/.test(cell)) {
      map.capacity = idx;
      hits += 1;
    }
  });

  return hits >= 3 ? map : null;
}

function splitRowCells(line: string): string[] {
  if (line.includes('|')) {
    return line
      .split('|')
      .map((c) => c.trim())
      .filter((c, i, arr) => !(c === '' && (i === 0 || i === arr.length - 1)));
  }
  if (line.includes('\t')) {
    return line.split('\t').map((c) => c.trim());
  }
  return line.split(/\s{2,}/).map((c) => c.trim());
}

/**
 * Reconstructs reading-order lines from positioned items (PDF text items or OCR boxes).
 * Automatically distinguishes:
 * - Multi-column doctor directories (reads column 1 top->bottom, then column 2...)
 * - Tabular horizontal rows (groups items on the same Y band joined by " | ")
 */
export function reconstructLayoutLinesFromItems(
  rawItems: LayoutTextItem[],
  pageWidth?: number
): string[] {
  const items = rawItems
    .map((it) => ({ ...it, text: it.text.replace(/\s+/g, ' ').trim() }))
    .filter((it) => it.text.length > 0);

  if (items.length === 0) return [];

  const minX = Math.min(...items.map((i) => i.x));
  const maxX = Math.max(...items.map((i) => i.x + Math.max(1, i.width)));
  const effectiveWidth = Math.max(pageWidth || 0, maxX - minX, 1);

  // Check if page is genuinely multi-column:
  // Multiple Dr./Prof. entries starting in distinct X-bands (not just column 0 of a table)
  const doctorStartItems = items.filter((it) => isDoctorEntryStartLine(it.text));
  const columnClusters = findColumnClusters(doctorStartItems, effectiveWidth);

  if (columnClusters.length >= 2) {
    // Assign every item to the nearest column center strictly using its X start boundary
    const boundaries: number[] = [];
    for (let i = 0; i < columnClusters.length - 1; i += 1) {
      boundaries.push((columnClusters[i] + columnClusters[i + 1]) / 2);
    }

    const bucketed: LayoutTextItem[][] = columnClusters.map(() => []);
    for (const item of items) {
      let colIdx = 0;
      for (let b = 0; b < boundaries.length; b += 1) {
        if (item.x >= boundaries[b]) {
          colIdx = b + 1;
        }
      }
      bucketed[colIdx].push(item);
    }

    const lines: string[] = [];
    for (const colItems of bucketed) {
      lines.push(...groupItemsIntoRows(colItems));
    }
    return lines;
  }

  return groupItemsIntoRows(items);
}

function findColumnClusters(
  doctorStarts: LayoutTextItem[],
  effectiveWidth: number
): number[] {
  if (doctorStarts.length < 2) return [];
  const xs = doctorStarts.map((d) => d.x).sort((a, b) => a - b);
  const gapThreshold = Math.max(90, effectiveWidth * 0.22);

  const clusters: number[][] = [[xs[0]]];
  for (let i = 1; i < xs.length; i += 1) {
    const prevCluster = clusters[clusters.length - 1];
    const prevAvg = prevCluster.reduce((s, v) => s + v, 0) / prevCluster.length;
    if (xs[i] - prevAvg >= gapThreshold) {
      clusters.push([xs[i]]);
    } else {
      prevCluster.push(xs[i]);
    }
  }

  // Filter out accidental stray outliers; require genuine column centers with >= 1 item each
  if (clusters.length < 2) return [];
  return clusters.map((c) => c[0]);
}

function groupItemsIntoRows(items: LayoutTextItem[]): string[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => {
    const avgH = Math.max(8, ((a.height || 10) + (b.height || 10)) / 2);
    if (Math.abs(a.y - b.y) <= avgH * 0.55) {
      return a.x - b.x;
    }
    return a.y - b.y;
  });

  const rows: LayoutTextItem[][] = [];
  for (const item of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const refY = lastRow[0].y;
      const tol = Math.max(6, Math.max(lastRow[0].height || 10, item.height || 10) * 0.55);
      if (Math.abs(item.y - refY) <= tol) {
        lastRow.push(item);
        continue;
      }
    }
    rows.push([item]);
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let line = row[0].text;
    for (let i = 1; i < row.length; i += 1) {
      const prev = row[i - 1];
      const cur = row[i];
      const gap = cur.x - (prev.x + Math.max(0, prev.width));
      const charH = Math.max(8, prev.height || 10);
      if (gap >= charH * 1.45) {
        line += ` | ${cur.text}`;
      } else {
        line += ` ${cur.text}`;
      }
    }
    const clean = line.trim();
    if (clean) lines.push(clean);
  }
  return lines;
}

function isIgnorableNoiseLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^[-_=*]{3,}$/.test(t)) return true;
  if (/^page\s+\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(t)) return true;
  if (/^s\.?\s*no\.?\s*[|\t]/i.test(t)) return true;
  return false;
}

function parseMappedTableRow(
  clinicId: string,
  rowLine: string,
  colMap: PdfTableColumnMap,
  sourceFileName: string,
  sourcePage: number | undefined,
  extractionSource: 'pdf_text' | 'ocr',
  averageConfidence: number,
  index: number
): BulkDoctorCandidate | null {
  const cells = splitRowCells(rowLine);
  const nameIdx = colMap.name ?? 0;
  const rawNameCell = (cells[nameIdx] || '').trim();
  if (!rawNameCell || rawNameCell.length < 3) return null;
  if (/^(?:doctor|name|s\.?\s*no|sl\.?)/i.test(rawNameCell) && !/^dr\.?/i.test(rawNameCell)) {
    return null;
  }

  // Build an isolated synthetic block ONLY from this row's mapped cells
  const blockLines: string[] = [];
  if (rawNameCell) blockLines.push(rawNameCell);
  if (colMap.qualifications !== undefined && cells[colMap.qualifications]) {
    blockLines.push(cells[colMap.qualifications]);
  }
  if (colMap.specialty !== undefined && cells[colMap.specialty]) {
    blockLines.push(cells[colMap.specialty]);
  }
  if (colMap.days !== undefined && cells[colMap.days]) {
    blockLines.push(cells[colMap.days]);
  }
  if (colMap.dates !== undefined && cells[colMap.dates]) {
    blockLines.push(cells[colMap.dates]);
  }
  if (colMap.hours !== undefined && cells[colMap.hours]) {
    blockLines.push(cells[colMap.hours]);
  }
  if (colMap.fee !== undefined && cells[colMap.fee]) {
    const feeVal = cells[colMap.fee];
    blockLines.push(/rs|inr|₹|fee/i.test(feeVal) ? feeVal : `Fee: ${feeVal}`);
  }
  if (colMap.capacity !== undefined && cells[colMap.capacity]) {
    const capVal = cells[colMap.capacity];
    blockLines.push(
      /max|cap|limit|patient|serial/i.test(capVal) ? capVal : `Max Patients: ${capVal}`
    );
  }

  // Preserve unmapped trailing cells safely on their own line inside THIS row only
  const parsed = parseDoctorOcrText(
    clinicId,
    blockLines.join('\n'),
    sourceFileName,
    averageConfidence
  );

  // If the Name column didn't start with "Dr." but is a real mapped table row, keep the name cleanly
  if (!parsed.draft.name && rawNameCell) {
    parsed.draft.name = rawNameCell.replace(/^\d+[.)]\s*/, '').trim();
    parsed.fieldMeta.name = {
      confidence: averageConfidence >= 80 ? 'medium' : 'low',
      reason: 'Extracted from table Name column without "Dr." prefix — please verify.',
    };
  }

  // Ensure exact row fields from explicit columns never get lost
  if (colMap.qualifications !== undefined && cells[colMap.qualifications] && !parsed.draft.qualifications) {
    parsed.draft.qualifications = cells[colMap.qualifications].trim();
    parsed.fieldMeta.qualifications = {
      confidence: averageConfidence >= 80 ? 'high' : 'medium',
      reason: 'Extracted from table Degree column.',
    };
  }
  if (colMap.specialty !== undefined && cells[colMap.specialty] && !parsed.draft.specialty) {
    parsed.draft.specialty = cells[colMap.specialty].trim();
    parsed.fieldMeta.specialty = {
      confidence: averageConfidence >= 80 ? 'high' : 'medium',
      reason: 'Extracted from table Speciality column.',
    };
  }
  if (colMap.capacity !== undefined && cells[colMap.capacity] && !parsed.draft.maxCapacity) {
    const capDigits = cells[colMap.capacity].match(/^\s*(\d{1,3})\s*$/)?.[1];
    if (capDigits && Number(capDigits) >= 1 && Number(capDigits) <= 300) {
      parsed.draft.maxCapacity = capDigits;
      parsed.fieldMeta.maxCapacity = {
        confidence: averageConfidence >= 80 ? 'high' : 'medium',
        reason: 'Extracted from explicit table Max Capacity column.',
      };
    }
  }

  const draftId = makeDraftId(clinicId, sourcePage, index);
  const draft: DoctorPhotoImportDraft = {
    ...parsed.draft,
    draftId,
    clinicId,
    rawOcrText: rowLine,
    sourcePage,
    extractionSource,
  };

  return buildCandidateFromParsed(draftId, draft, parsed.fieldMeta);
}

function buildCandidateFromParsed(
  draftId: string,
  draft: DoctorPhotoImportDraft,
  fieldMeta: Record<ImportFieldKey, FieldUncertaintyMeta>
): BulkDoctorCandidate {
  const missingCriticalFields: ImportFieldKey[] = [];
  if (!draft.name.trim()) missingCriticalFields.push('name');
  if (!draft.qualifications.trim()) missingCriticalFields.push('qualifications');
  if (!draft.specialty.trim()) missingCriticalFields.push('specialty');

  const uncertainFields = (Object.keys(fieldMeta) as ImportFieldKey[]).filter(
    (k) => fieldMeta[k].confidence === 'low' || fieldMeta[k].confidence === 'medium'
  );

  const needsReview =
    !draft.name.trim() ||
    fieldMeta.name.confidence !== 'high' ||
    uncertainFields.some((k) => k === 'name' || k === 'qualifications' || k === 'specialty' || k === 'consultationFee' || k === 'maxCapacity') ||
    draft.averageConfidence < 75;

  return {
    draftId,
    draft,
    fieldMeta,
    duplicateMatches: [],
    missingCriticalFields,
    uncertainFields,
    needsReview,
  };
}

/**
 * Pure multi-doctor splitter & parser.
 * Splits tables, numbered lists, multi-line doctor blocks, and single-doctor cards
 * into strictly isolated doctor candidate records — never mixing fields between doctors.
 */
export function extractMultipleDoctorsFromText(input: {
  clinicId: string;
  rawText: string;
  sourceFileName: string;
  sourcePage?: number;
  extractionSource: 'pdf_text' | 'ocr';
  averageConfidence: number;
}): BulkDoctorCandidate[] {
  const {
    clinicId,
    rawText,
    sourceFileName,
    sourcePage,
    extractionSource,
    averageConfidence,
  } = input;

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => !isIgnorableNoiseLine(l));

  if (lines.length === 0) return [];

  const candidates: BulkDoctorCandidate[] = [];

  // Mode 1: Detect explicit table header & parse mapped table rows
  let activeTableMap: PdfTableColumnMap | null = null;
  const nonTableLines: string[] = [];

  for (const line of lines) {
    const detectedHeader = detectTableHeaderMap(line);
    if (detectedHeader) {
      activeTableMap = detectedHeader;
      continue;
    }

    if (activeTableMap) {
      const cells = splitRowCells(line);
      if (cells.length >= 2) {
        const rowCand = parseMappedTableRow(
          clinicId,
          line,
          activeTableMap,
          sourceFileName,
          sourcePage,
          extractionSource,
          averageConfidence,
          candidates.length
        );
        if (rowCand) {
          candidates.push(rowCand);
          continue;
        }
      } else if (isDoctorEntryStartLine(line)) {
        // Switched away from table to block layout
        activeTableMap = null;
        nonTableLines.push(line);
        continue;
      } else {
        continue;
      }
    }

    nonTableLines.push(line);
  }

  // Mode 2: Parse non-table lines into isolated doctor blocks
  if (nonTableLines.length > 0) {
    const doctorStartIndexes: number[] = [];
    nonTableLines.forEach((line, idx) => {
      if (isDoctorEntryStartLine(line)) {
        doctorStartIndexes.push(idx);
      }
    });

    if (doctorStartIndexes.length >= 2) {
      for (let i = 0; i < doctorStartIndexes.length; i += 1) {
        const start = doctorStartIndexes[i];
        const end =
          i + 1 < doctorStartIndexes.length
            ? doctorStartIndexes[i + 1]
            : nonTableLines.length;
        const blockText = nonTableLines.slice(start, end).join('\n');
        const parsed = parseDoctorOcrText(
          clinicId,
          blockText,
          sourceFileName,
          averageConfidence
        );
        if (parsed.draft.name || parsed.draft.qualifications) {
          const draftId = makeDraftId(clinicId, sourcePage, candidates.length);
          const draft: DoctorPhotoImportDraft = {
            ...parsed.draft,
            draftId,
            clinicId,
            sourcePage,
            extractionSource,
          };
          candidates.push(buildCandidateFromParsed(draftId, draft, parsed.fieldMeta));
        }
      }
    } else if (candidates.length === 0) {
      // Single-doctor fallback (e.g. a single visiting card or prescription header)
      const joined = nonTableLines.join('\n');
      const parsed = parseDoctorOcrText(
        clinicId,
        joined,
        sourceFileName,
        averageConfidence
      );
      if (
        parsed.draft.name ||
        parsed.draft.qualifications ||
        parsed.draft.specialty ||
        parsed.draft.chamberTimings.length > 0
      ) {
        const draftId = makeDraftId(clinicId, sourcePage, 0);
        const draft: DoctorPhotoImportDraft = {
          ...parsed.draft,
          draftId,
          clinicId,
          sourcePage,
          extractionSource,
        };
        candidates.push(buildCandidateFromParsed(draftId, draft, parsed.fieldMeta));
      }
    } else if (doctorStartIndexes.length === 1) {
      const start = doctorStartIndexes[0];
      const blockText = nonTableLines.slice(start).join('\n');
      const parsed = parseDoctorOcrText(
        clinicId,
        blockText,
        sourceFileName,
        averageConfidence
      );
      if (parsed.draft.name) {
        const draftId = makeDraftId(clinicId, sourcePage, candidates.length);
        const draft: DoctorPhotoImportDraft = {
          ...parsed.draft,
          draftId,
          clinicId,
          sourcePage,
          extractionSource,
        };
        candidates.push(buildCandidateFromParsed(draftId, draft, parsed.fieldMeta));
      }
    }
  }

  return candidates;
}

function normalizeNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(prof|professor|dr|doctor|retd|retired)\b\.?/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Checks duplicates strictly inside the active clinic + within the current import batch.
 * Never deletes or merges records automatically.
 */
export function detectBatchDuplicates(
  candidates: BulkDoctorCandidate[],
  existingClinicDoctors: Doctor[]
): BulkDoctorCandidate[] {
  return candidates.map((cand, idx) => {
    const matches: DuplicateDoctorMatch[] = [];
    const name = cand.draft.name.trim();
    if (name) {
      // 1. Compare against active clinic's existing doctors ONLY
      const existingMatches = findPotentialDuplicateDoctors(name, existingClinicDoctors);
      for (const m of existingMatches) {
        matches.push({ ...m, source: 'existing' });
      }

      // 2. Compare against earlier records in the same batch (intra-batch duplicate detection)
      const normKey = normalizeNameKey(name);
      if (normKey.length >= 3) {
        for (let j = 0; j < candidates.length; j += 1) {
          if (j === idx) continue;
          const other = candidates[j];
          const otherKey = normalizeNameKey(other.draft.name);
          if (otherKey && otherKey === normKey) {
            const pageNote = other.draft.sourcePage ? ` (PDF p.${other.draft.sourcePage})` : '';
            matches.push({
              doctorId: other.draftId,
              name: other.draft.name,
              qualifications: other.draft.qualifications,
              reason: `Duplicate name also found in row #${j + 1}${pageNote}.`,
              source: 'batch',
            });
            break; // One batch warning per row is enough
          }
        }
      }
    }

    return {
      ...cand,
      duplicateMatches: matches,
      needsReview: cand.needsReview || matches.length > 0,
    };
  });
}

/**
 * Safe pre-selection rule:
 * Pre-select ONLY clean, high-confidence, non-duplicate records.
 * Uncertain OCR entries and duplicates remain UNCHECKED until the admin explicitly reviews them.
 */
export function getSafeAutoSelectedDraftIds(candidates: BulkDoctorCandidate[]): Set<string> {
  const selected = new Set<string>();
  for (const cand of candidates) {
    if (
      cand.draft.name.trim() &&
      !cand.needsReview &&
      cand.duplicateMatches.length === 0
    ) {
      selected.add(cand.draftId);
    }
  }
  return selected;
}

/**
 * Converts Tesseract.js line/word output (when available) into LayoutTextItem[] so
 * multi-column and table-formatted photographs keep columns cleanly separated.
 */
function extractItemsFromTesseractResult(data: unknown): LayoutTextItem[] {
  const items: LayoutTextItem[] = [];
  if (!data || typeof data !== 'object') return items;
  const blocks = (data as { blocks?: unknown[] }).blocks;
  if (Array.isArray(blocks)) {
    for (const block of blocks) {
      const paragraphs = (block as { paragraphs?: unknown[] }).paragraphs;
      if (!Array.isArray(paragraphs)) continue;
      for (const para of paragraphs) {
        const lines = (para as { lines?: unknown[] }).lines;
        if (!Array.isArray(lines)) continue;
        for (const line of lines) {
          const l = line as {
            text?: string;
            bbox?: { x0: number; y0: number; x1: number; y1: number };
          };
          if (l.text && l.bbox) {
            items.push({
              text: l.text.trim(),
              x: l.bbox.x0,
              y: l.bbox.y0,
              width: Math.max(1, l.bbox.x1 - l.bbox.x0),
              height: Math.max(8, l.bbox.y1 - l.bbox.y0),
            });
          }
        }
      }
    }
  }
  return items;
}

async function runOcrOnImageSource(
  source: Blob | HTMLCanvasElement,
  signal: AbortSignal | undefined,
  onStageProgress: (label: string, fraction: number) => void
): Promise<{ rawText: string; confidence: number }> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (signal?.aborted) return;
      if (typeof m.progress === 'number') {
        onStageProgress(
          m.status === 'recognizing text' ? 'Reading text with local OCR...' : 'Loading local OCR engine...',
          m.progress
        );
      }
    },
  });

  const abortHandler = () => {
    void worker.terminate();
  };
  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    if (signal?.aborted) throw new Error('Import cancelled.');
    const result = await worker.recognize(source, {}, { blocks: true });
    if (signal?.aborted) throw new Error('Import cancelled.');

    const layoutItems = extractItemsFromTesseractResult(result.data);
    const reconstructedLines =
      layoutItems.length >= 2 ? reconstructLayoutLinesFromItems(layoutItems) : [];

    const rawText =
      reconstructedLines.length > 0
        ? reconstructedLines.join('\n')
        : (result.data.text || '').trim();

    return {
      rawText,
      confidence: Math.max(0, Math.min(100, Math.round(result.data.confidence || 0))),
    };
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    await worker.terminate();
  }
}

async function preprocessImageBlob(file: File): Promise<Blob> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 2400;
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
    const d = imageData.data;
    for (let i = 0; i < d.length; i += 4) {
      const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const enhanced = Math.max(0, Math.min(255, (gray - 128) * 1.25 + 128));
      d[i] = enhanced;
      d[i + 1] = enhanced;
      d[i + 2] = enhanced;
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

/**
 * Extracts text from a PDF buffer using pdfjs-dist locally.
 * Used directly by both the browser uploader and automated Node unit tests.
 */
export async function extractPdfPagesLayoutText(
  pdfBytes: Uint8Array,
  options?: {
    maxPages?: number;
    workerSrc?: string;
    onPageText?: (pageNum: number, totalPages: number) => void;
    renderPageForOcr?: (pageNum: number) => Promise<void>;
  }
): Promise<{
  totalPages: number;
  pages: Array<{ pageNumber: number; lines: string[]; rawText: string; hasEmbeddedText: boolean }>;
}> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs').catch(
    () => import('pdfjs-dist')
  );

  if (options?.workerSrc && 'GlobalWorkerOptions' in pdfjsLib) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = options.workerSrc;
  }

  const loadingTask = pdfjsLib.getDocument({
    data: pdfBytes,
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  const limit = Math.min(pdf.numPages, options?.maxPages ?? MAX_PDF_PAGES_TO_SCAN);
  const pages: Array<{
    pageNumber: number;
    lines: string[];
    rawText: string;
    hasEmbeddedText: boolean;
  }> = [];

  try {
    for (let pageNum = 1; pageNum <= limit; pageNum += 1) {
      options?.onPageText?.(pageNum, limit);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const items: LayoutTextItem[] = [];
      for (const raw of textContent.items) {
        if (!('str' in raw)) continue;
        const str = String(raw.str || '').trim();
        if (!str) continue;
        const transform = Array.isArray(raw.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
        const x = Number(transform[4]) || 0;
        // PDF origin is bottom-left; flip Y to top-down reading order
        const y = viewport.height - (Number(transform[5]) || 0);
        const width = Math.max(1, Number(raw.width) || str.length * 4);
        const height = Math.max(8, Number(raw.height) || Math.abs(Number(transform[3])) || 10);
        items.push({ text: str, x, y, width, height });
      }

      const lines = reconstructLayoutLinesFromItems(items, viewport.width);
      const rawText = lines.join('\n');
      const hasEmbeddedText = rawText.replace(/\s+/g, '').length >= 25;

      pages.push({ pageNumber: pageNum, lines, rawText, hasEmbeddedText });
    }
  } finally {
    await loadingTask.destroy();
  }

  return { totalPages: pdf.numPages, pages };
}

async function processPdfFileInBrowser(
  clinicId: string,
  file: File,
  signal: AbortSignal | undefined,
  onProgress: (stage: string, fraction: number) => void
): Promise<{
  candidates: BulkDoctorCandidate[];
  sourceTexts: SourceDocumentText[];
  warnings: string[];
  pagesProcessed: number;
}> {
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  if (signal?.aborted) throw new Error('Import cancelled.');

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;

  const warnings: string[] = [];
  if (pdf.numPages > MAX_PDF_PAGES_TO_SCAN) {
    warnings.push(
      `PDF "${file.name}" has ${pdf.numPages} pages; scanned the first ${MAX_PDF_PAGES_TO_SCAN} pages.`
    );
  }
  const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES_TO_SCAN);
  const candidates: BulkDoctorCandidate[] = [];
  const sourceTexts: SourceDocumentText[] = [];

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
      if (signal?.aborted) throw new Error('Import cancelled.');
      onProgress(
        `Reading PDF "${file.name}" — page ${pageNum} of ${pageCount}...`,
        (pageNum - 1) / pageCount
      );

      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const items: LayoutTextItem[] = [];
      for (const raw of textContent.items) {
        if (!('str' in raw)) continue;
        const str = String(raw.str || '').trim();
        if (!str) continue;
        const transform = Array.isArray(raw.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
        items.push({
          text: str,
          x: Number(transform[4]) || 0,
          y: viewport.height - (Number(transform[5]) || 0),
          width: Math.max(1, Number(raw.width) || str.length * 4),
          height: Math.max(8, Number(raw.height) || Math.abs(Number(transform[3])) || 10),
        });
      }

      const lines = reconstructLayoutLinesFromItems(items, viewport.width);
      const embeddedText = lines.join('\n');
      const hasEmbeddedText = embeddedText.replace(/\s+/g, '').length >= 25;

      if (hasEmbeddedText) {
        sourceTexts.push({
          sourceFileName: file.name,
          sourcePage: pageNum,
          extractionSource: 'pdf_text',
          averageConfidence: 96,
          rawText: embeddedText,
        });
        const pageCandidates = extractMultipleDoctorsFromText({
          clinicId,
          rawText: embeddedText,
          sourceFileName: file.name,
          sourcePage: pageNum,
          extractionSource: 'pdf_text',
          averageConfidence: 96,
        });
        candidates.push(...pageCandidates);
      } else {
        // Scanned PDF page: render to Canvas and run local Tesseract.js OCR
        const renderViewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(renderViewport.width);
        canvas.height = Math.ceil(renderViewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          warnings.push(`Could not create Canvas to OCR scanned page ${pageNum} of "${file.name}".`);
          continue;
        }
        await page.render({ canvasContext: ctx, viewport: renderViewport, canvas }).promise;

        const ocrOut = await runOcrOnImageSource(canvas, signal, (stage, frac) => {
          onProgress(
            `PDF "${file.name}" page ${pageNum}/${pageCount} (scanned): ${stage}`,
            ((pageNum - 1) + frac) / pageCount
          );
        });

        sourceTexts.push({
          sourceFileName: file.name,
          sourcePage: pageNum,
          extractionSource: 'ocr',
          averageConfidence: ocrOut.confidence,
          rawText: ocrOut.rawText,
        });

        const pageCandidates = extractMultipleDoctorsFromText({
          clinicId,
          rawText: ocrOut.rawText,
          sourceFileName: file.name,
          sourcePage: pageNum,
          extractionSource: 'ocr',
          averageConfidence: ocrOut.confidence,
        });
        candidates.push(...pageCandidates);
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  return { candidates, sourceTexts, warnings, pagesProcessed: pageCount };
}

export interface ProcessBulkFilesOptions {
  clinicId: string;
  files: File[];
  existingClinicDoctors: Doctor[];
  onProgress?: (update: OcrProgressUpdate) => void;
  signal?: AbortSignal;
}

/**
 * Processes one or more photos and/or single/multi-page PDFs 100% locally in the browser.
 * Strictly scopes all resulting doctor candidates to `clinicId`. Zero Firestore writes.
 */
export async function processBulkDoctorFiles({
  clinicId,
  files,
  existingClinicDoctors,
  onProgress,
  signal,
}: ProcessBulkFilesOptions): Promise<BulkDoctorImportResult> {
  if (!files.length) {
    throw new Error('Please select at least one image or PDF file.');
  }

  const allCandidates: BulkDoctorCandidate[] = [];
  const allSourceTexts: SourceDocumentText[] = [];
  const warnings: string[] = [];
  let totalPagesProcessed = 0;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    if (signal?.aborted) throw new Error('Import cancelled.');

    const validationError = validateDoctorImportFile(file);
    if (validationError) {
      warnings.push(validationError);
      continue;
    }

    const basePct = (i / files.length) * 100;
    const spanPct = (1 / files.length) * 100;

    if (isPdfFile(file)) {
      const pdfRes = await processPdfFileInBrowser(
        clinicId,
        file,
        signal,
        (stage, frac) => {
          onProgress?.({
            stage,
            progress: Math.min(99, Math.round(basePct + frac * spanPct)),
          });
        }
      );
      allCandidates.push(...pdfRes.candidates);
      allSourceTexts.push(...pdfRes.sourceTexts);
      warnings.push(...pdfRes.warnings);
      totalPagesProcessed += pdfRes.pagesProcessed;
    } else {
      onProgress?.({
        stage: `Preparing image ${i + 1} of ${files.length}: ${file.name}...`,
        progress: Math.min(98, Math.round(basePct + spanPct * 0.08)),
      });
      const prepared = await preprocessImageBlob(file);
      const ocrOut = await runOcrOnImageSource(prepared, signal, (stage, frac) => {
        onProgress?.({
          stage: `Image ${i + 1}/${files.length} (${file.name}): ${stage}`,
          progress: Math.min(99, Math.round(basePct + (0.1 + frac * 0.9) * spanPct)),
        });
      });

      allSourceTexts.push({
        sourceFileName: file.name,
        extractionSource: 'ocr',
        averageConfidence: ocrOut.confidence,
        rawText: ocrOut.rawText,
      });

      const imgCandidates = extractMultipleDoctorsFromText({
        clinicId,
        rawText: ocrOut.rawText,
        sourceFileName: file.name,
        extractionSource: 'ocr',
        averageConfidence: ocrOut.confidence,
      });
      allCandidates.push(...imgCandidates);
      totalPagesProcessed += 1;
    }
  }

  onProgress?.({ stage: 'Checking duplicates & preparing review table...', progress: 100 });

  const checkedCandidates = detectBatchDuplicates(allCandidates, existingClinicDoctors);

  return {
    clinicId,
    candidates: checkedCandidates,
    sourceTexts: allSourceTexts,
    warnings,
    totalFilesProcessed: files.length,
    totalPagesProcessed,
  };
}

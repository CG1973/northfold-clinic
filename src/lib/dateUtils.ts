import { WEEKDAYS_BN, WEEKDAYS_EN } from './clinicData';
import type { Language } from '../types';

export function getTodayIST(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getWeekdayFromDateStr(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function isSunday(dateStr: string): boolean {
  return getWeekdayFromDateStr(dateStr) === 0;
}

export function formatReadableDate(dateStr: string, lang: Language): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const weekday = getWeekdayFromDateStr(dateStr);

  if (lang === 'bn') {
    const formatted = new Intl.DateTimeFormat('bn-IN', {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(dt);
    return `${WEEKDAYS_BN[weekday]}, ${formatted}`;
  }

  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(dt);
  return `${WEEKDAYS_EN[weekday]}, ${formatted}`;
}

export function formatShortDate(dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

export function formatWeekdays(weekdays: number[], lang: Language): string {
  const sorted = [...weekdays].filter((d) => d >= 1 && d <= 6).sort((a, b) => a - b);
  if (sorted.length === 6) {
    return lang === 'bn' ? 'রবিবার বাদে প্রতিদিন' : 'Mon – Sat (Closed Sunday)';
  }
  const names = lang === 'bn' ? WEEKDAYS_BN : WEEKDAYS_EN;
  return sorted.map((d) => (lang === 'bn' ? names[d] : names[d].slice(0, 3))).join(', ');
}

export function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

export function isValidIndianPhone(raw: string): boolean {
  const cleaned = normalizeIndianPhone(raw);
  return /^[6-9]\d{9}$/.test(cleaned);
}

export function buildSlotId(doctorId: string, sessionId: string, appointmentDate: string): string {
  return `${doctorId}__${sessionId}__${appointmentDate}`;
}

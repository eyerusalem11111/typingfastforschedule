import { CurrentUser, SupportedLanguage, TutorInterviewStatus, TutorProfile, TutorRegistration21 } from '../types';
import { formatShortTutorId, normalizeSequentialId } from './idGenerator';

const VALID_INTERVIEW_STATUSES = new Set<TutorInterviewStatus>([
  'not_scheduled',
  'scheduled',
  'live_now',
  'completed',
  'passed',
  'needs_follow_up',
  'failed',
]);

export function normalizeTutorInterviewStatus(raw: unknown): TutorInterviewStatus {
  const normalized = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_') as TutorInterviewStatus;
  if (VALID_INTERVIEW_STATUSES.has(normalized)) {
    return normalized;
  }
  return 'not_scheduled';
}

export function sanitizeInterviewRoomId(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '');
  if (cleaned.length >= 8 && cleaned.startsWith('AdorInterview-')) {
    return cleaned;
  }
  return '';
}

export function sanitizeInterviewCustomUrl(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject invalid URLs safely
  }
  return '';
}

export function buildUniqueInterviewRoomId(tutorId?: string): string {
  const safeTutorCode =
    (normalizeSequentialId(String(tutorId || ''), 'AT') || formatShortTutorId(String(tutorId || 'AT001')))
      .replace(/[^A-Za-z0-9]/g, '') || 'AT001';

  let randomToken = '';
  try {
    if (typeof window !== 'undefined' && window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      window.crypto.getRandomValues(bytes);
      randomToken = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall back cleanly below
  }
  if (!randomToken) {
    randomToken = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 12);
  }
  return `AdorInterview-${safeTutorCode}-${randomToken}`;
}

export function buildInterviewPortalLink(roomId: string, customUrl?: string): string {
  const safeCustom = sanitizeInterviewCustomUrl(customUrl);
  if (safeCustom) {
    return safeCustom;
  }
  const safeRoom = sanitizeInterviewRoomId(roomId) || buildUniqueInterviewRoomId('AT001');
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/?view=tutor&interviewRoom=${encodeURIComponent(safeRoom)}`;
  }
  return `https://adortutorial.com/?view=tutor&interviewRoom=${encodeURIComponent(safeRoom)}`;
}

export function formatInterviewScheduledAt(raw?: string, language: SupportedLanguage = 'en'): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const dt = new Date(val);
    if (!Number.isNaN(dt.getTime())) {
      const localeMap: Record<SupportedLanguage, string> = {
        en: 'en-US',
        am: 'am-ET',
        om: 'om-ET',
        ti: 'ti-ET',
        so: 'so-SO',
        ar: 'ar-EG',
        fr: 'fr-FR',
        es: 'es-ES',
        de: 'de-DE',
        zh: 'zh-CN',
        sw: 'sw-KE',
      };
      return dt.toLocaleString(localeMap[language] || 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    }
  } catch {
    // Fall back to raw formatted string
  }
  return val.replace('T', ' ');
}

export function toDateTimeLocalInputValue(raw?: string): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(val)) {
    return val;
  }
  try {
    const dt = new Date(val);
    if (!Number.isNaN(dt.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    }
  } catch {
    // Ignore parse error
  }
  return '';
}

export interface ResolvedTutorInterviewState {
  interviewRoomId: string;
  interviewCustomUrl: string;
  interviewStatus: TutorInterviewStatus;
  interviewScheduledAt: string;
  interviewNotes: string;
  interviewUpdatedAt: number;
}

export function resolveTutorInterviewFields(
  tutor?: Partial<TutorProfile> | null,
  reg?: Partial<TutorRegistration21> | null,
  user?: Partial<CurrentUser> | null
): ResolvedTutorInterviewState {
  const candidates = [tutor, reg, user].filter(Boolean) as Array<Record<string, any>>;
  const ranked = [...candidates].sort((a, b) => {
    const ta = Number(a.interviewUpdatedAt || a.updatedAt || 0);
    const tb = Number(b.interviewUpdatedAt || b.updatedAt || 0);
    return tb - ta;
  });

  let interviewRoomId = '';
  let interviewCustomUrl = '';
  let customUrlPicked = false;
  let interviewStatus: TutorInterviewStatus = 'not_scheduled';
  let statusPicked = false;
  let interviewScheduledAt = '';
  let interviewNotes = '';
  let interviewUpdatedAt = 0;

  for (const src of ranked) {
    const candRoom = sanitizeInterviewRoomId(src.interviewRoomId);
    if (!interviewRoomId && candRoom) {
      interviewRoomId = candRoom;
    }
    if (!customUrlPicked && src.interviewCustomUrl !== undefined) {
      interviewCustomUrl = sanitizeInterviewCustomUrl(src.interviewCustomUrl);
      customUrlPicked = true;
    }
    const candStatus = normalizeTutorInterviewStatus(src.interviewStatus);
    if (!statusPicked && src.interviewStatus) {
      interviewStatus = candStatus;
      statusPicked = true;
    }
    if (!interviewScheduledAt && typeof src.interviewScheduledAt === 'string' && src.interviewScheduledAt.trim()) {
      interviewScheduledAt = src.interviewScheduledAt.trim();
    }
    if (!interviewNotes && typeof src.interviewNotes === 'string' && src.interviewNotes.trim()) {
      interviewNotes = src.interviewNotes.trim();
    }
    const ts = Number(src.interviewUpdatedAt || 0);
    if (ts > interviewUpdatedAt) {
      interviewUpdatedAt = ts;
    }
  }

  return {
    interviewRoomId,
    interviewCustomUrl,
    interviewStatus,
    interviewScheduledAt,
    interviewNotes,
    interviewUpdatedAt,
  };
}

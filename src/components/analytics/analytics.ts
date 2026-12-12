import { formatDateTimeInTimeZone } from '@/utils/timezone';

export const chartColors = [
  'var(--dd-series-1, #3b82f6)',
  'var(--dd-series-2, #10b981)',
  'var(--dd-series-3, #f59e0b)',
  'var(--dd-series-4, #f43f5e)',
  'var(--dd-series-5, #8b5cf6)',
  'var(--dd-series-6, #06b6d4)',
  'var(--dd-series-7, #ec4899)'
];

export const hasNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const shortDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function metric(value: number | null | undefined, unit = ''): string {
  return hasNumber(value) ? numberFormat.format(value) + unit : '-';
}

export function signedPercent(value: number | null | undefined): string {
  return (hasNumber(value) && value > 0 ? '+' : '') + metric(value, '%');
}

export function compactCaption(value: string | null | undefined): string {
  const normalized = (value ?? '').replace(/\s+/g, ' ').trim();
  return normalized || 'Untitled';
}

export function httpUrl(value: string | null | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    return;
  }
}

export function publicationLabel(publishedAt: string, publishedTime?: string | null, timeZone?: string): string {
  const instant = publishedTime || (publishedAt?.includes('T') ? publishedAt : null);
  if (instant && !/^\d{4}-\d{2}-\d{2}$/.test(instant) && Number.isFinite(Date.parse(instant))) {
    return formatDateTimeInTimeZone(instant, timeZone);
  }
  return publishedAt?.slice(0, 10) || '-';
}

export function publicationParts(label: string): { date: string; time: string } {
  const match = label.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (!match) return { date: label || '-', time: '' };
  const [, year, month, day, time] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const date = Number.isFinite(parsed.getTime()) ? shortDateFormat.format(parsed) : `${year}-${month}-${day}`;
  return { date, time: time ?? '' };
}

export interface ChartMetric {
  key: string;
  label: string;
  value: number | null | undefined;
  unit?: string;
  axis?: 'left' | 'right';
  kind?: 'bar' | 'line';
  deltaPct?: number | null;
}

export interface ChartDay {
  date: string;
  values: Record<string, number | null | undefined>;
}

export type TableValue = string | number | null | undefined;
export interface TableColumn<Row> {
  key: string;
  label: string;
  value: (row: Row) => TableValue;
  display?: (value: TableValue) => string;
  align?: 'left' | 'right';
}

export function downloadTableCsv(filename: string, rows: TableValue[][]): void {
  const csv = rows.map((row) => row.map((value) => {
    let cell = typeof value === 'string' ? value : hasNumber(value) ? String(value) : '-';
    if (typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(value)) cell = "'" + cell;
    return '"' + cell.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');

  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type KpiSummaryLike = {
  id: string;
  label: string;
  deltaText?: string | null;
};

export function kpiIconType(kpi: Pick<KpiSummaryLike, 'id' | 'label'>, index: number): 'impressions' | 'reach' | 'audience' | 'engagement' {
  const id = `${kpi.id} ${kpi.label}`.toLowerCase();
  if (id.includes('engag') || id.includes('interact')) return 'engagement';
  if (id.includes('follow') || id.includes('audience')) return 'audience';
  if (id.includes('reach')) return 'reach';
  if (id.includes('impress') || id.includes('view')) return 'impressions';
  return (['impressions', 'reach', 'audience', 'engagement'] as const)[index % 4];
}

export function shortKpiLabel(kpi: Pick<KpiSummaryLike, 'id' | 'label'>): string {
  const type = kpiIconType(kpi, 0);
  if (type === 'impressions' && /views/i.test(kpi.label)) return kpi.label;
  if (type === 'impressions') return 'Total impressions';
  if (type === 'reach') return 'Daily reach';
  if (type === 'audience') return 'Audience';
  if (type === 'engagement') return 'Engagement rate';
  return kpi.label;
}

export function formatSignedPercentToken(raw: string): string {
  const sign = raw.startsWith('+') ? '+' : raw.startsWith('-') || raw.startsWith('\u2212') ? '-' : '';
  const numeric = Number(raw.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(numeric)) return raw;
  const formatted = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(numeric);
  return `${sign}${formatted}%`;
}

const shortDayMonthFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function shortDate(iso: string): string {
  const m = (iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso?.slice(0, 10) || '-';
  const parsed = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isFinite(parsed.getTime()) ? shortDayMonthFmt.format(parsed) : iso.slice(0, 10);
}

export function compactKpiNote(kpi: KpiSummaryLike): { lead: string; rest: string; tone: string } {
  const raw = (kpi.deltaText || '').trim();
  if (!raw) return { lead: '', rest: '-', tone: '' };
  const type = kpiIconType(kpi, 0);

  if (type === 'impressions') {
    const pctMatch = raw.match(/^([+\u2212-]\d[\d.,]*%)/);
    if (pctMatch) {
      const lead = formatSignedPercentToken(pctMatch[1]);
      const tone = lead.startsWith('+') ? 'bs-delta--up' : 'bs-delta--down';
      const comparable = /like for like|comparable/i.test(raw);
      return { lead, rest: comparable ? ' on comparable days' : ' vs previous period', tone };
    }
  }

  if (type === 'reach') {
    const chMatch = raw.match(/across\s+(\d+)\s+channel/i);
    if (chMatch) {
      const n = Number(chMatch[1]);
      return { lead: '', rest: `Sum across ${n} ${n === 1 ? 'channel' : 'channels'}`, tone: '' };
    }
  }

  if (type === 'audience') {
    const netMatch = raw.match(/^([+\u2212-]?\d[\d.,]*)\s*net/i);
    const asOfMatch = raw.match(/as of\s+(\d{4}-\d{2}-\d{2})/i);
    if (netMatch) {
      const netRaw = netMatch[1];
      const lead = `${netRaw} net`;
      const tone = netRaw.startsWith('+') ? 'bs-delta--up' : netRaw.startsWith('-') || netRaw.startsWith('\u2212') ? 'bs-delta--down' : '';
      const datePart = asOfMatch ? ` · As of ${shortDate(asOfMatch[1])}` : '';
      return { lead, rest: datePart, tone };
    }
    if (asOfMatch) {
      return { lead: '', rest: `As of ${shortDate(asOfMatch[1])}`, tone: '' };
    }
  }

  if (type === 'engagement') {
    const interMatch = raw.match(/^([\d,]+)\s+interactions\s*[÷/]\s*[\d,]+\s+([a-z\s]+)/i);
    if (interMatch) {
      const basis = interMatch[2].trim().replace(/\s*·.*$/, '');
      return { lead: '', rest: `${interMatch[1]} interactions ÷ ${basis}`, tone: '' };
    }
  }

  const concise = raw.split(/[;·]/)[0].trim();
  const leadMatch = concise.match(/^([+\u2212-]\d[\d.,]*%?)(\s.*)$/);
  if (leadMatch) {
    const lead = leadMatch[1].endsWith('%') ? formatSignedPercentToken(leadMatch[1]) : leadMatch[1];
    const tone = lead.startsWith('+') ? 'bs-delta--up' : 'bs-delta--down';
    return { lead, rest: leadMatch[2], tone };
  }
  return { lead: '', rest: concise, tone: '' };
}

export function postCopy(title: string | null | undefined): { headline: string; excerpt: string } {
  const raw = (title || '').trim();
  if (!raw) return { headline: 'Untitled post', excerpt: '' };
  const lines = raw.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.length >= 2) {
    return {
      headline: lines[0],
      excerpt: lines.slice(1).join(' ')
    };
  }
  const single = lines[0] || raw;
  const sentenceBreak = single.search(/[.!?]\s+/);
  if (sentenceBreak > 18 && sentenceBreak < 90) {
    return {
      headline: single.slice(0, sentenceBreak + 1).trim(),
      excerpt: single.slice(sentenceBreak + 1).trim()
    };
  }
  return { headline: single, excerpt: '' };
}

let cachedRegionNames: Intl.DisplayNames | null = null;
try {
  cachedRegionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  cachedRegionNames = null;
}

export function formatCountry(codeOrName: string): string {
  const trimmed = (codeOrName || '').trim();
  if (/^[A-Za-z]{2}$/.test(trimmed) && cachedRegionNames) {
    try {
      return cachedRegionNames.of(trimmed.toUpperCase()) || trimmed.toUpperCase();
    } catch {
      return trimmed.toUpperCase();
    }
  }
  return trimmed || 'Unknown';
}

export function postAgeLabel(publishedAt: string, referenceDate?: string): string {
  const pubMs = Date.parse(publishedAt.includes('T') ? publishedAt : `${publishedAt.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(pubMs)) return '';
  const refMs = referenceDate ? Date.parse(`${referenceDate.slice(0, 10)}T23:59:59Z`) : Date.now();
  const diffDays = Math.max(0, Math.floor((refMs - pubMs) / 86400000));
  if (diffDays === 0) return '<1d old';
  return `${diffDays}d old`;
}

const PLANNER_COMPOSER_NETWORKS = new Set(['instagram', 'tiktok', 'youtube', 'linkedin', 'twitter', 'facebook']);

export function buildPlannerRemixQuery(params: {
  blogId: number;
  network?: string | null;
  scheduledAt?: string | null;
  aiPrompt?: string | null;
  sourceNote?: string | null;
}): Record<string, string> {
  const query: Record<string, string> = {
    blogId: String(params.blogId),
    compose: '1'
  };
  const net = (params.network || '').trim().toLowerCase();
  if (PLANNER_COMPOSER_NETWORKS.has(net)) {
    query.network = net;
  }
  const sched = (params.scheduledAt || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(sched)) {
    query.scheduledAt = sched;
  }
  const prompt = (params.aiPrompt || '').replace(/\s+/g, ' ').trim();
  if (prompt) {
    query.aiPrompt = prompt.length > 280 ? `${prompt.slice(0, 277)}...` : prompt;
  }
  const note = (params.sourceNote || '').replace(/\s+/g, ' ').trim();
  if (note) {
    query.sourceNote = note.length > 140 ? `${note.slice(0, 137)}...` : note;
  }
  return query;
}

const WEEKDAY_SHORT = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function nextLocalDateTimeForSlot(dayLabel: string, hourRange: string, nowMs = Date.now()): string | undefined {
  const dayPrefix = (dayLabel || '').trim().slice(0, 3).toLowerCase();
  const targetDow = WEEKDAY_SHORT.indexOf(dayPrefix as (typeof WEEKDAY_SHORT)[number]);
  const hourMatch = (hourRange || '').match(/^\s*(\d{1,2})/);
  if (targetDow < 0 || !hourMatch) return undefined;
  const targetHour = Math.max(0, Math.min(23, Number(hourMatch[1])));
  const now = new Date(nowMs);
  let daysAhead = (targetDow - now.getDay() + 7) % 7;
  if (daysAhead === 0 && now.getHours() >= targetHour) daysAhead = 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, targetHour, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:00`;
}

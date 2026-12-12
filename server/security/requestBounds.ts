import { isNetworkKey } from '../workspaceTemplate.js';

export function requestLimit(path: string): number {
  if (path === '/api/v2/media/upload') return 15 * 1024 ** 2;
  if (path === '/api/v2/inbox/knowledge') return 3 * 1024 ** 2;
  if (path.startsWith('/api/v2/media/multipart/') && path.includes('/part/')) return 16 * 1024 ** 2;
  return 1024 ** 2;
}

const record = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v));
const strings: Record<string, number> = {
  text: 32000, firstComment: 8000, notes: 8000, name: 256, title: 512, description: 16000,
  filename: 256, mimeType: 128, label: 256, slug: 128, url: 8192, thumbnailUrl: 8192,
  email: 320, scheduledAt: 64, handle: 512, bio: 8000, couponCode: 128
};

function bounded(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (typeof value === 'string') return value.length <= 65536;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 500 && value.every(item => bounded(item, depth + 1));
  if (!record(value)) return true;
  const fields = Object.entries(value);
  return fields.length <= 256 && fields.every(([key, v]) => {
    if (key.length > 128) return false;
    if (Object.hasOwn(strings, key) && v != null && (typeof v !== 'string' || v.length > strings[key])) return false;
    if (key === 'networks') return Array.isArray(v) && v.length <= 32 && v.every(isNetworkKey);
    if (key === 'media') return Array.isArray(v) && v.length <= 20 && v.every(item =>
      record(item) && typeof item.url === 'string' && item.url.length > 0 &&
      typeof item.type === 'string' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(item.type) && bounded(item, depth + 1));
    if (key === 'networkOverrides' && v != null && (!record(v) ||
        !Object.entries(v).every(([net, override]) => isNetworkKey(net) && record(override)))) return false;
    return bounded(v, depth + 1);
  });
}

// Shared by the Fastify and edge route adapters. Binary chunks and signed
// provider payloads have their own parsers and must retain the original bytes.
export function validWorkspaceBody(path: string, body: unknown): boolean {
  if (body == null || !path.startsWith('/api/v2/') || path.startsWith('/api/v2/webhooks/') ||
      path.includes('/part/')) return true;
  if (!record(body)) return false;
  if (path.endsWith('/threads/:id/status') && (typeof body.status !== 'string' || !['UNREAD','PENDING','RESOLVED'].includes(body.status))) return false;
  if (path.includes('/smart-links/') && body.buttons !== undefined &&
      (!Array.isArray(body.buttons) || body.buttons.length > 100 || !body.buttons.every(record))) return false;
  if (path.includes('/planner/') && body.status !== undefined && typeof body.status !== 'string') return false;
  if (path === '/api/v2/media/upload' || path === '/api/v2/inbox/knowledge') {
    const { dataBase64, ...metadata } = body;
    return (dataBase64 === undefined || typeof dataBase64 === 'string') && bounded(metadata);
  }
  return bounded(body);
}

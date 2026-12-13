import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DailyMetricPoint, NetworkKey } from '../types.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;
const FROM = '2026-11-10';
const TO = '2026-11-11';

const row = (date: string, patch: Partial<DailyMetricPoint>): DailyMetricPoint => ({
  date,
  impressions: 0,
  reach: 0,
  followers: 0,
  interactions: 0,
  clicks: 0,
  ...patch
});

async function seed(h: Harness, series: Partial<Record<NetworkKey, DailyMetricPoint[]>>) {
  const user = (await h.repo.getUserById(h.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
  for (const net of Object.keys(series) as NetworkKey[]) {
    brand.connections[net].connected = true;
    brand.connections[net].accountId = `${net}-acct`;
    brand.connections[net].accountHandle = `@${net}`;
  }
  user.workspace.metricsSeries[String(h.blogId)] = series as Record<string, DailyMetricPoint[]>;
  await h.repo.saveUser(user);
}

async function summary(h: Harness, network = 'brandSummary') {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=${network}&dateFrom=${FROM}&dateTo=${TO}`,
    headers: { cookie: h.cookie }
  });
  expect(res.statusCode).toBe(200);
  const data = res.json().data as {
    kpis: Array<{ id: string; label: string; value: unknown; deltaText: string }>;
    series: Array<DailyMetricPoint & { followersAsOf?: string | null; visitors?: number }>;
  };
  return { data, followers: data.kpis.find((k) => k.id === 'followers')! };
}

async function csv(h: Harness, network = 'brandSummary') {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/export.csv?blogId=${h.blogId}&network=${network}&dateFrom=${FROM}&dateTo=${TO}`,
    headers: { cookie: h.cookie }
  });
  expect(res.statusCode).toBe(200);
  const [header, ...lines] = res.body.trim().split('\r\n');
  const cols = header.split(',');
  return lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#127 audience is one carried-forward stock for the KPI, the chart, the CSV and the PDF', () => {
  it('Instagram 90 -> 100 and X 200 on day two: card 300, series and CSV end at 300, known net +10', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('stock-127-a@example.com', 'instagram');
    await seed(h, {
      instagram: [row('2026-11-09', { followers: 90, followersObserved: true }), row(FROM, { followers: 100, followersObserved: true })],
      twitter: [row(TO, { followers: 200, followersObserved: true })]
    });

    const { data, followers } = await summary(h);
    expect(followers.value).toBe(300);
    expect(followers.deltaText).toContain('+10 net');
    expect(followers.deltaText).toContain('1 of 2 accounts have a baseline');
    // Chart series: day one only knows Instagram (100), day two knows both (300).
    expect(data.series.map((p) => [p.date, p.followers, p.followersAsOf])).toEqual([
      [FROM, 100, FROM],
      [TO, 300, FROM]
    ]);
    const lines = await csv(h);
    expect(lines.map((l) => [l.date, l.followers])).toEqual([
      [FROM, '100'],
      [TO, '300']
    ]);

    // The archived report and its PDF state the same net change and the same closing stock.
    const rep = await h.app.inject({
      method: 'POST',
      url: '/api/v2/reports/generate',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, format: 'PDF', title: 'Stock', dateFrom: FROM, dateTo: TO }
    });
    expect(rep.statusCode).toBe(200);
    expect(rep.json().data.summaryMetrics.followersDelta).toBe(10);
    const pdf = await h.app.inject({
      method: 'GET',
      url: `/api/v2/reports/${rep.json().data.id}/download`,
      headers: { cookie: h.cookie }
    });
    const pdfText = pdf.rawPayload.toString('latin1');
    expect(pdfText).toContain('(+10)');
    expect(pdfText).toContain(`(${TO}) Tj 120 0 Td (n/a) Tj 110 0 Td (n/a) Tj 100 0 Td (300) Tj`);
  });

  it('a known 100 before the window with no later change is an audience of 100, not 0', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('stock-127-b@example.com', 'instagram');
    await seed(h, { instagram: [row('2026-11-01', { followers: 100, followersObserved: true })] });

    const brand = await summary(h);
    expect(brand.followers.value).toBe(100);
    expect(brand.followers.deltaText).toContain('as of 2026-11-01');
    expect(brand.followers.deltaText).toContain('Net change unavailable');
    expect(brand.data.series.every((p) => p.followers === 100 && p.followersAsOf === '2026-11-01')).toBe(true);
    const channel = await summary(h, 'instagram');
    expect(channel.followers.value).toBe(100);

    const rep = await h.app.inject({
      method: 'POST',
      url: '/api/v2/reports/generate',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, format: 'PDF', title: 'Stock', dateFrom: FROM, dateTo: TO }
    });
    expect(rep.json().data.summaryMetrics.followersDelta).toBeNull();
  });

  it('days before the first observation are unknown, not an audience of zero', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('stock-127-c@example.com', 'instagram');
    await seed(h, {
      instagram: [row(FROM, { impressions: 40 }), row(TO, { impressions: 10, followers: 500, followersObserved: true })]
    });
    const { data } = await summary(h);
    expect(data.series.map((p) => [p.followers, p.followersObserved, p.followersAsOf])).toEqual([
      [0, false, null],
      [500, true, TO]
    ]);
    const lines = await csv(h);
    expect(lines.map((l) => l.followers)).toEqual(['', '500']);
  });

  it('website visitors 10 then 2 are daily counts: no -8 net and no part of the audience', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('stock-127-d@example.com', 'instagram');
    await seed(h, { instagram: [row('2026-11-09', { followers: 100, followersObserved: true })] });
    const visit = async (id: string, visitorId: string, createdAt: string) =>
      h.repo.insertWebEvent({
        id,
        blogId: h.blogId,
        visitorId,
        sessionId: `s-${id}`,
        eventType: 'pageview',
        path: '/',
        eventName: 'page_view',
        utmSource: null,
        utmMedium: null,
        referrer: null,
        countryCode: 'ID',
        countryName: 'Indonesia',
        createdAt
      });
    for (let i = 0; i < 10; i += 1) await visit(`d1-${i}`, `v${i}`, `${FROM}T12:00:00.000Z`);
    for (let i = 0; i < 2; i += 1) await visit(`d2-${i}`, `v${i}`, `${TO}T12:00:00.000Z`);

    const brand = await summary(h);
    expect(brand.followers.value).toBe(100);
    expect(brand.followers.deltaText).not.toContain('-8');
    expect(brand.data.series.map((p) => [p.followers, p.visitors])).toEqual([
      [100, 10],
      [100, 2]
    ]);
    const web = await summary(h, 'web');
    expect(web.followers.label).toBe('Visitors (latest day)');
    expect(web.followers.value).toBe(2);
    expect(web.followers.deltaText).not.toContain('net');
    const lines = await csv(h);
    expect(lines.map((l) => [l.followers, l.web_visitors])).toEqual([
      ['100', '10'],
      ['100', '2']
    ]);
  });
});

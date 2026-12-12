import { afterEach, describe, expect, it, vi } from 'vitest';
import { setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness, kpiOf } from './audit7Batch7Harness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Current 7 days: 2026-11-27 .. 2026-12-03. Previous 7 days: 2026-11-20 .. 2026-11-26.
const TODAY = '2026-12-03T05:00:00.000Z';
const CURRENT = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
const PREVIOUS = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
const flat = (dates: string[]) => dates.map((date) => ({ date, impressions: 100 }));

describe('Analytics audit #33 (#146): an incomplete previous period never inflates growth', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`7 x 100 now vs one imported row of 100 before is +0.0% on 1 of 7 days, not +600.0% (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a146-partial-${label.toLowerCase()}@example.com`, makeRepo());
      // The previous period really was 100 a day, but only one of its rows was imported.
      await h.seedDaily('instagram', [...flat(CURRENT), { date: '2026-11-23', impressions: 100 }]);

      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      const kpi = kpiOf(data, 'impressions');
      expect(kpi.value).toBe(700);
      expect(kpi.deltaText).not.toContain('600.0%');
      expect(kpi.deltaText).toBe(
        '+0.0% vs previous 7 days, like for like on the 1 of 7 days measured in both periods (100 vs 100); the rest is not comparable'
      );
      expect(data.comparison).toMatchObject({
        metric: 'views',
        basis: 'subset',
        changePct: 0,
        currentValue: 100,
        previousValue: 100,
        comparedChannelDays: 1,
        observedChannelDays: 7,
        comparedDays: 1,
        periodDays: 7,
        currentOnlyChannelDays: 6,
        previousOnlyChannelDays: 0,
        previousDateFrom: '2026-11-20',
        previousDateTo: '2026-11-26'
      });
    });

    it(`with the previous period fully imported the same data is a plain 0.0%, and real growth is still reported (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a146-full-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [...flat(CURRENT), ...flat(PREVIOUS)]);

      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(kpiOf(data, 'impressions').deltaText).toBe('+0.0% vs previous 7 days');
      expect(data.comparison).toMatchObject({ basis: 'full', changePct: 0, comparedChannelDays: 7, observedChannelDays: 7 });

      // Double the current period: +100.0% on full coverage.
      await h.mutate((ws) => {
        for (const row of ws.metricsSeries[String(h.blogId)].instagram!) {
          if (row.date >= '2026-11-27') row.impressions = 200;
        }
      });
      const grown = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(kpiOf(grown, 'impressions').value).toBe(1400);
      expect(kpiOf(grown, 'impressions').deltaText).toBe('+100.0% vs previous 7 days');
    });

    it(`a channel missing from the previous period is left out of both sides, per channel-day (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a146-channel-${label.toLowerCase()}@example.com`, makeRepo());
      // Instagram is complete in both periods; Facebook history only exists for the current one.
      await h.seedDaily('instagram', [...flat(CURRENT), ...flat(PREVIOUS)]);
      await h.seedDaily('facebook', flat(CURRENT));

      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      const kpi = kpiOf(data, 'impressions');
      expect(kpi.value).toBe(1400);
      // Naive: (1400 - 700) / 700 = +100.0%. Like for like: Instagram 700 vs 700.
      expect(kpi.deltaText).toBe(
        '+0.0% vs previous 7 days, like for like on the 7 of 14 channel-days measured in both periods (700 vs 700); the rest is not comparable'
      );
      expect(data.comparison).toMatchObject({ basis: 'subset', comparedChannelDays: 7, observedChannelDays: 14, channels: 2 });
    });

    it(`no shared measured day means no percentage at all; no previous data reads as before (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a146-none-${label.toLowerCase()}@example.com`, makeRepo());
      // Current: only the first day. Previous: only the last day. Nothing lines up.
      await h.seedDaily('instagram', [
        { date: '2026-11-27', impressions: 100 },
        { date: '2026-11-26', impressions: 10 }
      ]);
      const disjoint = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(kpiOf(disjoint, 'impressions').deltaText).toBe(
        'Recorded over last 7 days · no like-for-like comparison with the previous 7 days (no shared measured days, or a zero baseline)'
      );
      expect(disjoint.comparison).toMatchObject({ basis: 'unavailable', changePct: null });

      const h2 = await createBrandHarness(`a146-noprev-${label.toLowerCase()}@example.com`, makeRepo());
      await h2.seedDaily('instagram', flat(CURRENT));
      const noPrev = (await h2.summary('network=brandSummary&days=7')).json().data;
      expect(kpiOf(noPrev, 'impressions').deltaText).toBe('Recorded over last 7 days');
    });

    it(`a previous-period row whose impressions are flagged invalid is not a baseline (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a146-invalid-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [
        ...flat(CURRENT),
        ...flat(PREVIOUS).map((row, i) => (i < 6 ? { ...row, impressions: 5, invalid: ['impressions' as const] } : row))
      ]);
      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(data.comparison).toMatchObject({ basis: 'subset', comparedChannelDays: 1, currentValue: 100, previousValue: 100 });
      expect(kpiOf(data, 'impressions').deltaText).toContain('+0.0% vs previous 7 days, like for like on the 1 of 7 days');
    });
  }
});

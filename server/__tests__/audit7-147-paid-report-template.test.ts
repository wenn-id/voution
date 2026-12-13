import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdCampaign } from '../types.js';
import { setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness, type BrandHarness } from './audit7Batch7Harness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TODAY = '2026-12-03T05:00:00.000Z';
const FROM = '2026-11-03';
const TO = '2026-12-02';

function campaign(blogId: number, patch: Partial<AdCampaign> = {}): AdCampaign {
  return {
    id: 'meta-cmp-1',
    blogId,
    platform: 'metaAds',
    name: 'Year-end sale',
    objective: 'OUTCOME_SALES',
    status: 'ACTIVE',
    dailyBudget: 10,
    spend: 100,
    impressions: 2000,
    clicks: 5,
    conversions: 3,
    revenue: 300,
    conversionDefinition: 'purchase (7d click, 1d view)',
    externalId: '1200001',
    source: 'imported',
    currency: 'USD',
    metricsWindow: { since: FROM, until: TO, preset: 'last_30d' },
    metricsAsOf: '2026-12-03T04:00:00.000Z',
    importGeneration: 'gen-1',
    ...patch
  };
}

async function seedCampaigns(h: BrandHarness, campaigns: AdCampaign[]) {
  await h.mutate((ws, brand) => {
    brand.metaAdsImport = {
      generationId: 'gen-1',
      completedAt: '2026-12-03T04:00:00.000Z',
      since: FROM,
      until: TO,
      preset: 'last_30d',
      campaigns: campaigns.length
    };
    ws.adCampaigns.push(...campaigns);
  });
}

async function generate(h: BrandHarness, templateId: string, dateFrom = FROM, dateTo = TO) {
  const res = await h.post('/api/v2/reports/generate', {
    blogId: h.blogId,
    format: 'PDF',
    title: 'Paid review',
    templateId,
    dateFrom,
    dateTo
  });
  return res;
}

async function pdfText(h: BrandHarness, id: string): Promise<string> {
  const res = await h.get(`/api/v2/reports/${id}/download`);
  expect(res.statusCode).toBe(200);
  return res.rawPayload.toString('latin1');
}

describe('Analytics audit #34 (#147): the paid report template delivers paid metrics', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`one campaign with spend 100, 5 clicks and revenue 300 is reported as spend 100 and ROAS 3.00x (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a147-paid-${label.toLowerCase()}@example.com`, makeRepo());
      await seedCampaigns(h, [campaign(h.blogId)]);
      // Another channel's clicks in the same window must not leak into the paid document.
      await h.seedDaily('instagram', [{ date: '2026-11-20', impressions: 9876, reach: 4321, clicks: 77 }]);

      const res = await generate(h, 'tpl-ads-roi');
      expect(res.statusCode).toBe(200);
      const report = res.json().data;
      const spend = report.sections.find((s: { name: string }) => s.name === 'Campaign Spend & ROAS');
      expect(spend.status).toBe('included');
      expect(spend.window).toEqual({ since: FROM, until: TO });
      expect(spend.spendByCurrency).toEqual([
        {
          currency: 'USD',
          spend: 100,
          impressions: 2000,
          clicks: 5,
          conversions: 3,
          revenue: 300,
          roas: 3,
          campaigns: 1,
          revenueCampaigns: 1
        }
      ]);
      expect(spend.rows).toEqual([
        { label: 'Spend', value: 'USD 100.00' },
        { label: 'Clicks', value: '5' },
        { label: 'Revenue', value: 'USD 300.00' },
        { label: 'ROAS', value: '3.00x' }
      ]);
      // The sections the template names but the document cannot back are stated as unavailable.
      expect(
        report.sections.map((s: { name: string; status: string }) => [s.name, s.status])
      ).toEqual([
        ['Campaign Spend & ROAS', 'included'],
        ['Ad Groups & Keywords', 'unavailable'],
        ['SmartLink Clicks', 'unavailable'],
        ['Web Attribution', 'unavailable']
      ]);

      const pdf = await pdfText(h, report.id);
      expect(pdf).toContain('Campaign Spend & ROAS');
      expect(pdf).toContain('USD 100.00');
      expect(pdf).toContain('3.00x');
      expect(pdf).toContain('Not included in this report');
      expect(pdf).toContain('Ad Groups & Keywords');
      // No generic four-KPI executive summary and no brand daily table with another channel's clicks.
      expect(pdf).not.toContain('Executive Performance Summary');
      expect(pdf).not.toContain('Recent Daily Telemetry Breakdown');
      expect(pdf).not.toContain('9876');
      expect(pdf).not.toContain('(77)');
    });

    it(`the resolved sections are frozen with the archive: later campaign changes do not alter the document (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a147-frozen-${label.toLowerCase()}@example.com`, makeRepo());
      await seedCampaigns(h, [campaign(h.blogId)]);
      const report = (await generate(h, 'tpl-ads-roi')).json().data;
      const before = await pdfText(h, report.id);

      await h.mutate((ws) => {
        const c = ws.adCampaigns.find((x) => x.blogId === h.blogId)!;
        c.spend = 999;
        c.revenue = 1;
      });
      const after = await pdfText(h, report.id);
      expect(after).toBe(before);
      expect(after).toContain('USD 100.00');
      expect(after).not.toContain('999.00');
      const archived = (await h.workspace()).reportsHistory.find((r) => r.id === report.id)!;
      expect(archived.sections?.[0].spendByCurrency?.[0]).toMatchObject({ spend: 100, roas: 3 });
    });

    it(`campaigns measured over other dates, or in another currency, are never blended in (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a147-window-${label.toLowerCase()}@example.com`, makeRepo());
      await seedCampaigns(h, [
        campaign(h.blogId),
        campaign(h.blogId, { id: 'meta-cmp-2', externalId: '1200002', currency: 'IDR', spend: 1500000, clicks: 40, revenue: null, conversions: null }),
        campaign(h.blogId, {
          id: 'meta-cmp-3',
          externalId: '1200003',
          spend: 5000,
          revenue: 50,
          metricsWindow: { since: '2026-10-01', until: '2026-10-30', preset: 'last_30d' }
        }),
        campaign(h.blogId, { id: 'cmp-local', externalId: undefined, source: 'local', spend: 777, revenue: 7 })
      ]);

      const report = (await generate(h, 'tpl-ads-roi')).json().data;
      const spend = report.sections[0];
      expect(spend.spendByCurrency.map((b: { currency: string; spend: number; roas: number | null; revenue: number | null }) => [b.currency, b.spend, b.revenue, b.roas])).toEqual([
        ['IDR', 1500000, null, null],
        ['USD', 100, 300, 3]
      ]);
      expect(spend.rows).toContainEqual({ label: 'ROAS (IDR)', value: 'n/a (no purchase value reported)' });
      expect(spend.rows).toContainEqual({ label: 'ROAS (USD)', value: '3.00x' });
      expect(spend.reason).toBe(
        'Left out: 1 campaign covers 2026-10-01 to 2026-10-30, not the report window; 1 locally created campaign has no measured figures.'
      );

      // A report over dates no campaign was measured for has no spend section at all (not zeros).
      const other = (await generate(h, 'tpl-ads-roi', '2026-11-10', '2026-11-20')).json().data;
      expect(other.sections[0]).toMatchObject({ status: 'unavailable', rows: [], spendByCurrency: [] });
      expect(other.sections[0].reason).toContain('No campaign was measured over 2026-11-10 to 2026-11-20.');
      expect(other.sections[0].reason).toContain('2 campaigns cover 2026-11-03 to 2026-12-02');
      const pdf = await pdfText(h, other.id);
      expect(pdf).not.toContain('USD 100.00');
      expect(pdf).toContain('Not included in this report');
    });

    it(`the catalogue says per section what the PDF delivers, and an unknown template is refused (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`a147-catalogue-${label.toLowerCase()}@example.com`, makeRepo());
      const templates = (await h.get('/api/v2/reports/templates/system')).json().data;
      const paid = templates.find((t: { id: string }) => t.id === 'tpl-ads-roi');
      expect(paid.sectionSupport.map((s: { name: string; supported: boolean }) => [s.name, s.supported])).toEqual([
        ['Campaign Spend & ROAS', true],
        ['Ad Groups & Keywords', false],
        ['SmartLink Clicks', false],
        ['Web Attribution', false]
      ]);
      expect(paid.description).not.toMatch(/UTM session attribution\.$/);

      expect((await generate(h, 'tpl-does-not-exist')).statusCode).toBe(400);

      // The monthly template keeps its brand layout and names what it does not contain.
      await h.seedDaily('instagram', [{ date: '2026-11-20', impressions: 9876, reach: 4321, clicks: 77 }]);
      const monthly = (await generate(h, 'tpl-monthly')).json().data;
      const pdf = await pdfText(h, monthly.id);
      expect(pdf).toContain('Executive Performance Summary');
      expect(pdf).toContain('9876');
      expect(pdf).toContain('Channel Breakdown');
      expect(pdf).toContain('Metric coverage');
      expect(pdf).toContain('Not included in this report: Top Performing Posts.');
    });
  }
});

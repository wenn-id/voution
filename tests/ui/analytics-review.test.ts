// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { apiRequest } from '@/services/api';
import Review from '@/components/analytics/AnalyticsReview.vue';
vi.mock('@/services/api', () => ({ apiRequest: vi.fn() }));
const data = {
  accounts: ['abc'],
  dateFrom: '2026-12-08',
  dateTo: '2026-12-09',
  version: 'fixture',
  facts: [
    {
      field: 'reach',
      value: 0,
      unit: 'reach',
      status: 'measured zero',
      accounts: ['instagram/abc'],
      measured: 2,
      days: 2,
      formula: 'Sum of measured days'
    }
  ],
  health: [
    {
      network: 'instagram',
      missing: [],
      pendingViews: [],
      pendingInteractions: ['2026-12-09'],
      dates: ['2026-12-09']
    }
  ],
  comparison: [
    {
      unit: 'views',
      paired: 1,
      expected: 2,
      matched: { now: 150, then: 100, pct: 50 },
      observed: { now: 150, then: 200, pct: -25 }
    }
  ]
};
async function setup() {
  vi.mocked(apiRequest).mockReset().mockResolvedValue({ data });
  const wrapper = mount(Review, { props: { blogId: 42, network: 'instagram', days: 2 } });
  wrapper.vm.inspect('reach');
  await flushPromises();
  return wrapper;
}
it('opens an inspected KPI and compares both bases with their actual totals', async () => {
  const w = await setup();
  expect(w.text()).toContain('measured zero');
  expect(w.text()).toContain('Sum of measured days');
  await w.findAll('nav button')[1].trigger('click');
  expect(w.get('tbody').text()).toContain('50%');
  await w.get('section select').setValue('observed');
  expect(w.get('tbody').text()).toContain('-25%');
  expect(w.get('tbody').text()).toContain('200');
  await w.get('form select').setValue('abc');
  await w.get('form').trigger('submit');
  await flushPromises();
  expect(w.get('a').attributes('href')).toContain('accountId=abc');
  w.unmount();
});
it('submits only the pending dates for the selected provider', async () => {
  const w = await setup();
  await w.findAll('nav button')[2].trigger('click');
  await w.get('section button').trigger('click');
  await flushPromises();
  expect(apiRequest).toHaveBeenCalledWith('/api/v2/brands/42/sync', {
    method: 'POST',
    body: JSON.stringify({ network: 'instagram', retryDates: ['2026-12-09'] })
  });
  expect(w.emitted('refresh')).toHaveLength(1);
  w.unmount();
});

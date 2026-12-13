import { describe, expect, it } from 'vitest';
import {
  buildPlannerRemixQuery,
  compactCaption,
  compactKpiNote,
  formatCountry,
  formatSignedPercentToken,
  httpUrl,
  kpiIconType,
  metric,
  nextLocalDateTimeForSlot,
  postAgeLabel,
  postCopy,
  publicationParts,
  shortDate,
  shortKpiLabel,
  signedPercent
} from '../analytics';

describe('Frontend Analytics UI helpers (Audit #8 Should-Fix #10)', () => {
  it('keeps native delivery units on KPI cards', () => {
    expect(shortKpiLabel({ id: 'impressions', label: 'YouTube Views' })).toBe('YouTube Views');
    expect(shortKpiLabel({ id: 'pageviews', label: 'Pageviews' })).toBe('Pageviews');
  });

  it('compactKpiNote condenses impressions, reach, audience, and engagement notes cleanly', () => {
    expect(
      compactKpiNote({
        id: 'impressions',
        label: 'Total Impressions',
        deltaText: '+2873.3% vs previous 30 days, like for like on the 30 of 61 channel-days measured'
      })
    ).toEqual({
      lead: '+2,873.3%',
      rest: ' on comparable days',
      tone: 'bs-delta--up'
    });

    expect(
      compactKpiNote({
        id: 'reach',
        label: 'Daily Reach',
        deltaText: 'Sum of daily reach across 4 channel(s); not unique people for the period'
      })
    ).toEqual({
      lead: '',
      rest: 'Sum across 4 channels',
      tone: ''
    });

    expect(
      compactKpiNote({
        id: 'reach',
        label: 'Daily Reach',
        deltaText: 'Sum across 1 channel'
      })
    ).toEqual({
      lead: '',
      rest: 'Sum across 1 channel',
      tone: ''
    });

    expect(
      compactKpiNote({
        id: 'audience',
        label: 'Audience',
        deltaText: '-11 net in last 30 days · as of 2026-12-01'
      })
    ).toEqual({
      lead: '-11 net',
      rest: ' · As of 1 Dec',
      tone: 'bs-delta--down'
    });

    expect(
      compactKpiNote({
        id: 'engagement',
        label: 'Social Engagement Rate',
        deltaText: '12,204 interactions ÷ 712,260 daily reach · Paid: — of impressions'
      })
    ).toEqual({
      lead: '',
      rest: '12,204 interactions ÷ daily reach',
      tone: ''
    });

    expect(compactKpiNote({ id: 'custom', label: 'Custom', deltaText: '' })).toEqual({
      lead: '',
      rest: '-',
      tone: ''
    });
  });

  it('kpiIconType and shortKpiLabel classify KPI cards deterministically', () => {
    expect(kpiIconType({ id: 'engagement', label: 'ER' }, 0)).toBe('engagement');
    expect(shortKpiLabel({ id: 'engagement', label: 'Social Engagement Rate (by daily reach)' })).toBe('Engagement rate');
    expect(shortKpiLabel({ id: 'followers', label: 'Total Followers' })).toBe('Audience');
    expect(formatSignedPercentToken('-14.25%')).toBe('-14.3%');
    expect(shortDate('2026-12-05')).toBe('5 Dec');
  });

  it('postCopy splits multi-line and sentence captions while handling empty input', () => {
    expect(postCopy('')).toEqual({ headline: 'Untitled post', excerpt: '' });
    expect(postCopy('First hook line\nSecond detail line\nThird line')).toEqual({
      headline: 'First hook line',
      excerpt: 'Second detail line Third line'
    });
    expect(postCopy('Big product launch announcement today! Read all details in the thread below.')).toEqual({
      headline: 'Big product launch announcement today!',
      excerpt: 'Read all details in the thread below.'
    });
  });

  it('formatCountry resolves ISO-2 codes and preserves full names or Unknown', () => {
    expect(formatCountry('ID')).toBe('Indonesia');
    expect(formatCountry('us')).toBe('United States');
    expect(formatCountry('Indonesia')).toBe('Indonesia');
    expect(formatCountry('')).toBe('Unknown');
  });

  it('postAgeLabel computes post age relative to referenceDate for outlier context', () => {
    expect(postAgeLabel('2026-12-05T08:00:00Z', '2026-12-05')).toBe('<1d old');
    expect(postAgeLabel('2026-12-01', '2026-12-05')).toBe('4d old');
    expect(postAgeLabel('not-a-date', '2026-12-05')).toBe('');
  });

  it('formats null vs zero cleanly and blocks unsafe non-HTTP URLs', () => {
    expect(metric(0)).toBe('0');
    expect(metric(null)).toBe('-');
    expect(metric(undefined)).toBe('-');
    expect(signedPercent(12.5)).toMatch(/^\+12[.,]5%$/);
    expect(signedPercent(-4)).toBe('-4%');
    expect(signedPercent(null)).toBe('-');
    expect(compactCaption('  Hello\n  world  ')).toBe('Hello world');
    expect(compactCaption('')).toBe('Untitled');
    expect(httpUrl('https://instagram.com/p/123')).toBe('https://instagram.com/p/123');
    expect(httpUrl('javascript:alert(1)')).toBeUndefined();
    expect(publicationParts('2026-12-05 14:30')).toEqual({ date: 'Dec 5, 2026', time: '14:30' });
  });

  it('buildPlannerRemixQuery validates networks, schedule format, and caps prompt length', () => {
    const longPrompt = 'A'.repeat(320);
    const q = buildPlannerRemixQuery({
      blogId: 900001,
      network: 'instagram',
      scheduledAt: '2026-12-12T12:00',
      aiPrompt: longPrompt,
      sourceNote: 'Remix top post'
    });
    expect(q.blogId).toBe('900001');
    expect(q.compose).toBe('1');
    expect(q.network).toBe('instagram');
    expect(q.scheduledAt).toBe('2026-12-12T12:00');
    expect(q.aiPrompt.length).toBe(280);
    expect(q.aiPrompt.endsWith('...')).toBe(true);
    expect(q.sourceNote).toBe('Remix top post');

    // Non-composer network & invalid schedule are safely dropped.
    const invalid = buildPlannerRemixQuery({
      blogId: 900001,
      network: 'web',
      scheduledAt: 'invalid-date'
    });
    expect(invalid.network).toBeUndefined();
    expect(invalid.scheduledAt).toBeUndefined();

    // Next local slot formatter produces valid datetime-local output.
    const slot = nextLocalDateTimeForSlot('Sat', '12:00-16:00', Date.parse('2026-12-06T06:00:00Z'));
    expect(slot).toMatch(/^\d{4}-\d{2}-\d{2}T12:00$/);
  });
});

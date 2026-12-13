import type { RouteRegistry, PlatformRepository, ReportArchiveItem } from '../types.js';
import { requireUser } from '../security/authGuard.js';
import { resolveBrandAccess } from '../security/brandAccess.js';
import { randomToken } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { isNetworkKey } from '../workspaceTemplate.js';
import { computeCanonicalBrandMetrics } from '../services/analyticsMetrics.js';
import { listMetricAccounts } from '../services/metricAccounts.js';
import {
  CALCULATION_VERSION,
  comparisons,
  completedThrough,
  importHealth,
  metricFacts
} from '../services/analyticsReview.js';
import { backtestDrops, cohorts } from '../services/analyticsEvidence.js';
import { journeys, importOrders, validExport, reconcile } from '../services/analyticsImports.js';
import {
  countPublicationsInRange,
  describePostInventoryCoverage,
  POST_INVENTORY_NETWORKS,
  postInventoryNotice,
  readPostWindow,
  selectPostsPublishedInWindow
} from '../services/postInventory.js';
import { classifyPostPillar, resolveBrandPillars } from '../services/contentIntelligence.js';
import { resolveReportingInterval } from '../services/reportingInterval.js';
import { resolveLocalDayBounds, shiftIsoDate } from '../services/reportingDay.js';

export function registerAnalyticsReview(app: RouteRegistry, repo: PlatformRepository) {
  app.get('/api/v2/evolution/review', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as Record<string, string>;
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const {
      brand,
      owner: { workspace }
    } = access;
    const bad = (error: string) => {
      reply.code(400);
      return { error };
    };
    const network = q.network || 'brandSummary';
    if (network !== 'brandSummary' && !isNetworkKey(network)) return bad('Unsupported network.');
    const accountId = q.accountId?.trim() || undefined;
    if (accountId && (network === 'brandSummary' || network === 'web'))
      return bad('Choose a provider before selecting an account.');
    const timeZone = brand.timezone;
    let range = resolveReportingInterval({ timeZone, dateFrom: q.dateFrom, dateTo: q.dateTo, days: q.days });
    if (!range.ok) return bad(range.error);
    const end = completedThrough(brand, network);
    if (q.completed === '1' && range.dateTo > end) {
      range = resolveReportingInterval({
        timeZone,
        dateFrom: q.dateFrom || shiftIsoDate(end, 1 - range.days),
        dateTo: end
      });
      if (!range.ok) return bad('No completed days in that interval.');
    }
    const { dateFrom, dateTo } = range;
    const previous = resolveReportingInterval({
      timeZone,
      dateFrom: q.previousFrom || range.prevDateFrom,
      dateTo: q.previousTo || range.prevDateTo
    });
    if (!previous.ok) return bad(previous.error);
    if ((q.completed === '1' && previous.dateTo > end) || previous.dateTo >= dateFrom)
      return bad('Choose a previous period ending before the current period.');
    const options = {
      workspace,
      brand,
      repo,
      accountId,
      network,
      fillMissingDates: true,
      skipPublicationCounts: true
    };
    const current = await computeCanonicalBrandMetrics({ ...options, dateFrom, dateTo });
    const prior = await computeCanonicalBrandMetrics({
      ...options,
      dateFrom: previous.dateFrom,
      dateTo: previous.dateTo,
      comparisonUnit: current.deliveryUnit
    });
    const net = network === 'brandSummary' ? undefined : network;
    const inventory = await readPostWindow(repo, brand, dateFrom, dateTo, net);
    const rows = selectPostsPublishedInWindow(
      workspace,
      brand,
      net ?? null,
      dateFrom,
      dateTo,
      inventory,
      accountId
    );
    const ids = net
      ? [
          brand.connections[net]?.accountId,
          ...listMetricAccounts(workspace, brand.blogId, net).map((a) => a.accountId),
          ...(workspace.metricsSeries[String(brand.blogId)]?.[net] ?? []).map((a) => a.accountId)
        ]
      : [];
    const health = importHealth(workspace, brand);
    const facts = metricFacts(current, workspace, brand, network, accountId);
    const coverage = describePostInventoryCoverage(
      workspace,
      brand,
      net ? [net] : POST_INVENTORY_NETWORKS,
      dateFrom,
      inventory,
      accountId
    );
    const notice = postInventoryNotice(brand, coverage);
    const count = net
      ? rows.length
      : countPublicationsInRange(workspace, brand.blogId, dateFrom, dateTo, brand.timezone, inventory)
          .publications;
    if (network !== 'web')
      facts.push({
        ...facts[0],
        field: 'contentCount',
        formula: 'Distinct posts published in this window',
        unit: 'posts',
        value: count,
        measured: notice ? 0 : range.days,
        status: notice ? 'partial' : count ? 'measured' : 'measured zero',
        last:
          rows
            .map((p) => p.publishedAt)
            .sort()
            .at(-1) ?? null,
        calendar: brand.timezone,
        excluded: notice ?? ''
      });
    const backtests = current.accounts.map((a) => ({
      account: a.network + '/' + a.accountId,
      ...backtestDrops(a.series.filter((p) => p.date <= completedThrough(brand, a.network)))
    }));
    return {
      data: {
        dateFrom,
        dateTo,
        previousFrom: previous.dateFrom,
        previousTo: previous.dateTo,
        accounts: [...new Set(ids.filter(Boolean))],
        engagementField:
          current.engagement.organicSocial &&
          (!current.engagement.web ||
            current.engagement.organicSocial.denominator !== null ||
            current.engagement.organicSocial.numerator > 0 ||
            current.engagement.organicSocial.uncoveredInteractions > 0)
            ? 'engagement.organicSocial'
            : current.engagement.web
              ? 'engagement.web'
              : 'engagement.paid',
        facts,
        health,
        backtests,
        history: brand.alertHistory ?? [],
        cohorts: cohorts(rows),
        comparison: comparisons(current, prior, network),
        version: CALCULATION_VERSION
      }
    };
  });
  app.get('/api/v2/evolution/attribution', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as Record<string, string>;
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const {
      brand,
      owner: { workspace }
    } = access;
    const range = resolveReportingInterval({
      dateFrom: q.dateFrom,
      dateTo: q.dateTo,
      timeZone: brand.timezone
    });
    const lookback = Number(q.lookback ?? 7);
    if (!range.ok || ![1, 7, 30].includes(lookback)) {
      reply.code(400);
      return { error: 'Invalid attribution interval.' };
    }
    const bounds = resolveLocalDayBounds(range.dateFrom, range.dateTo, brand.timezone);
    const since = new Date(Date.parse(bounds.sinceIso) - (lookback + 1) * 86400000).toISOString();
    const events = await repo.listWebEventsSince(brand.blogId, since, 10001, bounds.untilExclusiveIso);
    if (events.length > 10000) {
      reply.code(422);
      return { error: 'Event coverage exceeds 10,000 rows. Revenue withheld.' };
    }
    const inventory = await readPostWindow(
      repo,
      brand,
      shiftIsoDate(range.dateFrom, -90 - lookback),
      range.dateTo
    );
    const rows = selectPostsPublishedInWindow(
      workspace,
      brand,
      null,
      shiftIsoDate(range.dateFrom, -90 - lookback),
      range.dateTo,
      inventory
    );
    const { rules } = resolveBrandPillars(brand);
    const pillars = Object.fromEntries(
      rows.map((p) => [p.id, classifyPostPillar(p, rules, brand.postPillarOverrides)])
    );
    const history = await repo.getWebHistoryCoverage();
    return {
      data: {
        ...journeys(
          workspace,
          brand,
          events,
          rows,
          pillars,
          bounds.sinceIso,
          bounds.untilExclusiveIso,
          lookback
        ),
        retainedFrom: history.retainedFromIso,
        postKeys: rows.slice(0, 100).map((p) => ({ id: p.id, title: p.title.slice(0, 70) }))
      }
    };
  });
  app.post('/api/v2/evolution/review', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId: number;
      action: string;
      id: string;
      rows: unknown;
      network: string;
      dateFrom: string;
      dateTo: string;
    };
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const { brand, owner } = access;
    if (body.action === 'removeComparison') {
      const result = await runAtomicUserMutation(repo, owner.userId, (fresh) => {
        const reports = fresh.workspace.reportsHistory;
        const match = reports.find(
          (r) => r.blogId === brand.blogId && r.templateId === 'reconciliation' && r.id === body.id
        );
        if (!match) return { save: false, value: false };
        const original = match.originalReportId ?? match.id;
        fresh.workspace.reportsHistory = reports.filter(
          (r) =>
            r.blogId !== brand.blogId ||
            r.templateId !== 'reconciliation' ||
            (r.originalReportId ?? r.id) !== original
        );
        return { save: true, value: true };
      });
      if (!result?.value) reply.code(404);
      return { data: !!result?.value };
    }
    if (body.action === 'orders' || body.action === 'dismiss') {
      const result = await runAtomicUserMutation(repo, owner.userId, (fresh) => {
        const target = fresh.workspace.brands.find((b) => b.blogId === brand.blogId && !b.deleted);
        if (!target) return { save: false, value: false };
        if (body.action === 'orders') {
          const ok = importOrders(fresh.workspace, target, body.rows);
          return { save: ok, value: ok };
        }
        const alert = target.alertHistory?.find((a) => a.id === body.id && a.state === 'triggered');
        if (!alert) return { save: false, value: false };
        const history = target.alertHistory!;
        if (!history.some((a) => a.state === 'dismissed' && a.key === alert.key)) {
          history.unshift({
            ...alert,
            at: new Date().toISOString(),
            id: randomToken('dismiss', 8),
            state: 'dismissed'
          });
          target.alertHistory = history.slice(0, 200);
        }
        return { save: true, value: true };
      });
      if (!result?.value) {
        reply.code(400);
        return { error: 'Invalid or conflicting order data, order limit reached, or unknown alert.' };
      }
      return { data: { saved: true } };
    }
    if (user.role !== 'ADMIN' && user.plan === 'FREE') {
      reply.code(403);
      return { error: 'Report exports require Starter or higher.' };
    }
    const network = body.network;
    const range = resolveReportingInterval({
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
      timeZone: brand.timezone
    });
    if (
      body.action !== 'reconcile' ||
      !isNetworkKey(network) ||
      network === 'web' ||
      !range.ok ||
      !validExport(body.rows)
    ) {
      reply.code(400);
      return {
        error: 'Choose a provider and submit 1 to 366 unique rows with valid dates and nonnegative values.'
      };
    }
    const { dateFrom, dateTo } = range;
    const m = await computeCanonicalBrandMetrics({
      repo,
      workspace: owner.workspace,
      brand,
      network,
      dateFrom,
      dateTo,
      skipPublicationCounts: true
    });
    const differences = reconcile(owner.workspace, brand, network, m, body.rows);
    const originalId = randomToken('rep', 8);
    const sheet = (corrected: boolean): ReportArchiveItem => ({
      id: corrected ? randomToken('rep', 8) : originalId,
      blogId: brand.blogId,
      templateId: 'reconciliation',
      dateFrom,
      dateTo,
      format: 'PDF',
      title: network + ' reconciliation - ' + (corrected ? 'corrected' : 'original'),
      status: 'READY',
      createdAt: new Date().toISOString(),
      calculationVersion: CALCULATION_VERSION,
      originalReportId: corrected ? originalId : undefined,
      summaryMetrics: { impressions: null, reach: null, followersDelta: null, postsPublished: 0 },
      sections: [
        {
          name: 'Provider comparison',
          status: 'included',
          reason: 'Only compatible rows can be corrected. Live imports are unchanged.',
          rows: differences.map((d) => ({
            label: d.date + ' / ' + d.account + ' / ' + d.unit,
            value: [
              d.timezone,
              d.currency,
              d.attributionWindow,
              'Recorded ' + (d.local ?? 'unknown'),
              'Native ' + d.native,
              'Delta ' + (d.delta ?? 'unavailable'),
              d.reason,
              corrected ? 'Corrected ' + (d.corrected ?? 'withheld') : ''
            ]
              .filter(Boolean)
              .join(' | ')
          }))
        }
      ]
    });
    const reports = [sheet(false), sheet(true)];
    const saved = await runAtomicUserMutation(repo, owner.userId, (fresh) => {
      if (!fresh.workspace.brands.some((b) => b.blogId === brand.blogId && !b.deleted))
        return { save: false, value: false };
      const comparisons = fresh.workspace.reportsHistory.filter((r) => r.templateId === 'reconciliation');
      if (new TextEncoder().encode(JSON.stringify([...comparisons, ...reports])).length > 600000)
        return { save: false, value: false };
      fresh.workspace.reportsHistory.unshift(...reports);
      return { save: true, value: true };
    });
    if (!saved?.value) {
      reply.code(409);
      return {
        error:
          'Could not archive comparison. Remove old reconciliation pairs in Reports to free archive space.'
      };
    }
    return { data: { differences, archives: reports.map((r) => ({ id: r.id, title: r.title })) } };
  });
}

export type NetworkKey =
  | 'web'
  | 'instagram'
  | 'facebook'
  | 'tiktok'
  | 'youtube'
  | 'linkedin'
  | 'twitter'
  | 'pinterest'
  | 'threads'
  | 'bluesky'
  | 'twitch'
  | 'telegram'
  | 'discord'
  | 'gmb'
  | 'metaAds'
  | 'googleAds'
  | 'tiktokAds';

export type OAuthAppProviderKey =
  | 'meta'
  | 'facebook_login'
  | 'instagram'
  | 'threads'
  | 'google'
  | 'github'
  | 'tiktok'
  | 'twitter'
  | 'linkedin'
  | 'pinterest'
  | 'twitch';

export type SocialAuthProvider = 'google' | 'facebook' | 'github';

export interface LinkedSocialIdentity {
  provider: SocialAuthProvider;
  providerUserId: string;
  email: string;
  displayName?: string;
  linkedAt: string;
}

export interface OAuthAppSecretPair {
  clientId: string;
  clientSecret: string;
  configId?: string;
}

export interface BrandConnection {
  network: NetworkKey;
  label: string;
  category: 'websites' | 'social' | 'business' | 'advertising' | 'integrations';
  connected: boolean;
  verified?: boolean;
  authMode?: 'oauth' | 'token' | 'api_key' | 'app_password' | 'public_handle' | 'tracker' | 'unverified';
  accountId: string | null;
  accountHandle: string | null;
  lastSync: string | null;
  /** Dedicated identifier for the OAuth connect attempt that activated this connection. */
  connectAttemptId?: string;
  /** Null means grantor lookup failed. Undefined identifies pre-migration connections. */
  metaGrantorHash?: string | null;
  /** Website only: when the last Connections test beacon was accepted. Not traffic; never counted. */
  lastTestAt?: string | null;
  /** Meta channels: ISO timestamp when account-level Graph API /subscribed_apps succeeded. */
  webhookSubscribedAt?: string | null;
  webhookAccountId?: string;
  webhookConnectAttemptId?: string | null;
}

export interface BrandWhiteLabel {
  enabled: boolean;
  logoText: string;
  primaryColor: string;
  footerNote: string;
}

export interface BrandAiConfig {
  tone: string;
  targetAudience: string;
  brandVoice: string;
  bannedWords: string;
}

export interface BrandIntegrations {
  canva: boolean;
  googleDrive: boolean;
  slack: boolean;
  zapier: boolean;
  adobeExpress: boolean;
  lookerStudio: boolean;
}

export interface BrandMonthlyGoals {
  postsTarget: number | null;
  reachTarget: number | null;
  followersDeltaTarget: number | null;
  clicksTarget: number | null;
  updatedAt?: string;
}

export type GoalPaceStatus = 'achieved' | 'on_track' | 'behind' | 'unset' | 'unavailable';

export interface GoalPaceItem {
  key: 'posts' | 'reach' | 'followersDelta' | 'clicks';
  label: string;
  target: number | null;
  actual: number | null;
  expectedByToday: number | null;
  progressPct: number | null;
  status: GoalPaceStatus;
  note: string;
}

export type ActionBriefCta =
  | {
      kind: 'planner';
      label: string;
      network: NetworkKey;
      suggestedLocalTime?: string;
      aiPrompt: string;
      sourcePostId?: string;
    }
  | {
      kind: 'connections';
      label: string;
    };

export interface ActionBriefItem {
  id: string;
  priority: 'high' | 'medium' | 'positive';
  category: 'pace' | 'winner' | 'timing' | 'sync_health' | 'consistency';
  title: string;
  detail: string;
  evidence: string;
  cta: ActionBriefCta | null;
}

export interface BrandCommandCenter {
  monthLabel: string;
  monthKey: string;
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
  goals: BrandMonthlyGoals;
  hasClickTracking: boolean;
  pace: GoalPaceItem[];
  actionBrief: ActionBriefItem[];
  nextBestSlot: {
    network: NetworkKey;
    dayLabel: string;
    hourRange: string;
    localDateTime: string | null;
    sampleCount: number;
    avgScore: number;
    scoreUnit: 'reach' | 'views' | 'impressions' | 'interactions';
  } | null;
}

export interface ContentPillarRule {
  id: string;
  label: string;
  keywords: string[];
  color?: string;
}

export interface ContentPillarSummary {
  id: string;
  label: string;
  color: string;
  postsCount: number;
  sharePct: number;
  measuredCount: number;
  avgReach: number | null;
  avgViews: number | null;
  avgEngagementRate: number | null;
  liftVsMedianPct: number | null;
  smallSample: boolean;
}

export interface MirrorChannelEntry {
  postId: string;
  network: NetworkKey;
  networkLabel: string;
  format: string;
  publishedAt: string;
  permalink: string | null;
  reach: number | null;
  impressions: number | null;
  exposure: string | null;
  interactionBasis: string | null;
  views: number | null;
  interactions: number | null;
  engagementRate: number | null;
}

export interface CrossChannelMirrorGroup {
  groupId: string;
  headline: string;
  pillarId: string;
  pillarLabel: string;
  matchBasis: 'planner' | 'caption_similarity';
  similarityPct: number;
  publishedDate: string;
  winnerNetwork: NetworkKey | null;
  winnerMetric: 'reach' | 'views' | 'impressions' | 'interactions' | null;
  winnerRatio: number | null;
  channels: MirrorChannelEntry[];
}

export interface MirrorPlatformScore {
  network: NetworkKey;
  networkLabel: string;
  appearances: number;
  wins: number;
  avgReach: number | null;
  avgViews: number | null;
}

export interface BrandContentIntelligence {
  pillarsConfigured: ContentPillarRule[];
  isDefaultPillars: boolean;
  totalClassifiedPosts: number;
  medianScore: number | null;
  scoreUnit: 'reach' | 'views' | 'impressions' | 'interactions';
  pillars: ContentPillarSummary[];
  topPillar: { id: string; label: string; postsCount: number; liftVsMedianPct: number | null } | null;
  postPillars: Record<string, { pillarId: string; pillarLabel: string; source: 'manual' | 'auto' | 'uncategorized' }>;
  mirrors: CrossChannelMirrorGroup[];
  mirrorScoreboard: MirrorPlatformScore[];
}

export interface BrandAlertConfig {
  enabled: boolean;
  viralBreakout: boolean;
  viralMultiplier: number;
  reachDrop: boolean;
  syncHealth: boolean;
  postingGapDays: number | null;
  emailEnabled: boolean;
  webhookUrl: string | null;
  updatedAt?: string;
}

export interface Brand {
  webhookReview?: Array<{ network: 'instagram' | 'facebook'; accountId: string; attemptedAt: string }>;
  blogId: number;
  userId: number;
  name: string;
  timezone: string;
  currency: string;
  isSample: boolean;
  trackingKey?: string;
  websiteDomain?: string;
  deleted?: boolean;
  engagementRatioMode: 'REACH' | 'FOLLOWERS';
  tags: string[];
  whiteLabel: BrandWhiteLabel;
  aiConfig: BrandAiConfig;
  integrations: BrandIntegrations;
  connections: Record<NetworkKey, BrandConnection>;
  monthlyGoals?: BrandMonthlyGoals;
  contentPillars?: ContentPillarRule[];
  postPillarOverrides?: Record<string, string>;
  alertConfig?: BrandAlertConfig;
  alertLedger?: Record<string, string>;
  metaAdsSyncCursor?: {
    nextUrl?: string;
    after?: string;
    syncedSoFar?: number;
    updatedAt?: string;
    /** Import generation this cursor belongs to; a cursor from another day restarts the import. */
    generationId?: string;
    startedAt?: string;
  } | null;
  /** The last Meta campaign import that finished every page. Only its rows are reported as current. */
  metaAdsImport?: {
    generationId: string;
    completedAt: string;
    /** Provider date bounds of the campaign metrics; null when rows disagree or none were returned. */
    since: string | null;
    until: string | null;
    preset: 'last_30d';
    campaigns: number;
  } | null;
  /** Refreshed values of already-published campaigns, held until the running import completes. */
  metaAdsStaging?: AdCampaign[];
  /** The last Google Ads campaign import that finished cleanly. Only its rows are reported as current. */
  googleAdsImport?: {
    generationId: string;
    completedAt: string;
    since: string | null;
    until: string | null;
    preset: 'last_30d';
    campaigns: number;
  } | null;
  /** Optional MCC manager customer ID (10 digits) required as login-customer-id when querying this client account. */
  googleAdsLoginCustomerId?: string | null;
  /** The last TikTok Ads (Marketing API) campaign import that finished cleanly. */
  tiktokAdsImport?: {
    generationId: string;
    completedAt: string;
    since: string | null;
    until: string | null;
    preset: 'last_30d';
    campaigns: number;
  } | null;
}

export interface ActivePlanFundingEntry {
  orderId: string;
  plan: 'FREE' | 'STARTER' | 'ADVANCED' | 'ENTERPRISE_CUSTOM';
  startMs: number;
  endMs: number;
}

export interface UserProfile {
  userId: number;
  email: string;
  name: string;
  passwordHash: string;
  registered: string;
  trialUsed: boolean;
  trialDays: number;
  trialActive?: boolean;
  trialEndsAt?: string | null;
  trialDaysRemaining?: number;
  plan: 'FREE' | 'STARTER' | 'ADVANCED' | 'ENTERPRISE_CUSTOM';
  status: 'ACTIVE' | 'SUSPENDED';
  emailVerified?: boolean;
  /** True once this account has ever verified an email address (distinguishes email-change reverification from never-verified pre-squatted accounts). */
  emailEverVerified?: boolean;
  /** Expiry timestamp (ISO 8601) for the current pending email verification token (LOW-06). */
  verificationTokenExpiresAt?: string | null;
  /** Stored hash of the last verification token confirmed delivered so overlapping failed resends preserve it. */
  lastDeliveredVerificationToken?: string | null;
  /** Expiry timestamp (ISO 8601) for lastDeliveredVerificationToken. */
  lastDeliveredVerificationExpiresAt?: string | null;
  /** True while the current verificationToken has been saved but email delivery has not yet succeeded. */
  verificationTokenDeliveryPending?: boolean;
  verificationGeneration?: string;
  verificationAttempt?: number;
  verificationDeliveredAttempt?: number;
  role?: 'ADMIN' | 'USER';
  validUntil: string;
  brandLimit: number;
  creditedOrderIds?: string[];
  /** Order IDs currently funding the active paid subscription term (reset on plan change, appended on same-plan extension). */
  activeFundingOrderIds?: string[];
  /** Per-order term boundaries funding the active subscription so reversing one order preserves any remaining order's paid time. */
  activeFundingTerms?: ActivePlanFundingEntry[];
  /** ISO-8601 expiry floor from an independent backoffice grant so historical order refunds never cancel the grant. */
  planGrantFloorUntil?: string | null;
  /** Order IDs marked refunded or disputed so late settlement cannot credit them and webhook retries stay idempotent. */
  reversedOrderIds?: string[];
  /** Pending session-revocation flag set when demoting an ADMIN so failed cleanup retries safely without logging out unchanged USERs. */
  adminDemotionRevocationPending?: boolean;
  apiToken: string;
  /** Masked display prefix for static API token (e.g. `bm_live_1001_a1b2...`); raw token is never stored in workspace_json. */
  apiTokenPrefix?: string | null;
  apiTokenCreatedAt?: string | null;
  apiTokenLastUsedAt?: string | null;
  apiTokenExpiresAt?: string | null;
  totpEnabled: boolean;
  /** Last accepted 30-second TOTP counter step to prevent replay within the validity window (LOW-03). */
  lastTotpStep?: number | null;
  approvedMcpScopes: string[];
  socialIdentities?: LinkedSocialIdentity[];
  notificationPrefs?: {
    weeklyDigest: boolean;
    publishFailure: boolean;
  };
  features: Record<string, boolean>;
  authorities: string[];
}

export type DailyMetricField = 'impressions' | 'reach' | 'interactions' | 'clicks';

export type DeliveryUnit = 'impressions' | 'views' | 'pageviews';
export type DeliveryTotals = Record<DeliveryUnit, number | null>;

export interface DailyMetricPoint {
  /** Presence is independent of value. Old workspace rows have no field mask. */
  measuredFields?: DailyMetricField[];
  /** Reporting only. Native deliveries for this date, kept separate across networks. */
  deliveries?: DeliveryTotals;
  date: string;
  impressions: number;
  reach: number;
  followers: number;
  interactions: number;
  clicks: number;
  /**
   * Whether `followers` is a profile count the provider returned on this row's date.
   * true = observed on this date (a measured zero included); false = known not to be an observation
   * of this date (unknown at connect time, or a later count copied back by a pre-audit sync).
   * Absent on rows written before this flag existed: a positive value is then taken as observed and
   * zero as unknown.
   */
  followersObserved?: boolean;
  /**
   * Report output only: the oldest observation date behind a carried-forward `followers` stock
   * (null when no selected account has a known count as of this row's date).
   */
  followersAsOf?: string | null;
  /** Report output only: website visitors observed on this day (a daily count, never a stock). */
  visitors?: number;
  /**
   * Report output only: false on a day of the requested interval for which no selected channel has
   * a stored observation. Its metric values are placeholders (not measured zeros) and are reported
   * as null / empty. Absent or true = at least one stored observation exists for the day.
   */
  measured?: boolean;
  /**
   * Report output only (website rows): where the day's figures come from. raw = retained events;
   * finalized = facts materialised before the raw events were removed; partial = both, over disjoint
   * parts of the day; legacy_snapshot = an older stored row with no event coverage behind it.
   */
  webSource?: 'raw' | 'finalized' | 'partial' | 'legacy_snapshot';
  /** Report output only: distinct visitors cannot be computed for this day (identities not retained). */
  reachUnavailable?: boolean;
  /**
   * Provider account this row was measured for. Rows are keyed by brand, network, account and date.
   * Absent on rows written before attribution existed (see metricAccounts.ts) and on website rows.
   */
  accountId?: string;
  /**
   * Fields of this row whose stored value is known not to be a measurement of that day
   * (written by a pre-audit sync that stamped lifetime, rolling or estimated totals on a date).
   * Invalid fields are excluded from every sum until a real dated measurement overwrites them.
   */
  invalid?: DailyMetricField[];
}

/** A provider account that has produced daily observations for one brand network. */
export interface MetricAccountRecord {
  accountId: string;
  handle: string | null;
  firstSeenAt: string;
  /** Set when the account was disconnected or replaced; its history stays readable. */
  endedAt?: string;
}

/** One reading of provider counters that only ever expose a cumulative (lifetime) value. */
export interface CounterReading {
  views?: number;
  impressions?: number;
  interactions?: number;
}

export interface CounterObservation {
  /** UTC calendar date of the observation (YYYY-MM-DD). */
  date: string;
  /** Exact observation instant (ISO-8601). */
  at: string;
  values: CounterReading;
}

/** Lifetime counters of one provider object (video, post, channel), keyed by provider identity. */
export interface ObjectCounterSnapshot {
  /** Last observation taken on an earlier UTC date than `latest`; absent until a second day is observed. */
  previous?: CounterObservation;
  latest: CounterObservation;
}

/** A provider total that is NOT a daily measurement, stored with its exact interval and units. */
export interface MetricTotalSnapshot {
  /** Inclusive date labels attested by the provider, separate from the observation timestamp. */
  accountId?: string;
  calendar?: string;
  since?: string;
  until?: string;
  metric: string;
  value: number;
  unit: string;
  kind: 'lifetime' | 'rolling' | 'range_total';
  /** Null for lifetime counters. */
  intervalStart: string | null;
  intervalEnd: string;
  observedAt: string;
}

export interface MetricCoverageNote {
  /** What the daily change of this network is computed from. */
  basis: 'account_counter' | 'recent_objects' | 'dated_provider_report';
  /** Size limit of the recent-object list requested from the provider, when applicable. */
  objectLimit: number | null;
  objectsObserved: number;
  /** Objects with an observation on the previous UTC day (their change is attributable to today). */
  objectsCovered: number;
  observedAt: string;
}

export interface NetworkMetricSnapshot {
  schema: 1;
  objects: Record<string, ObjectCounterSnapshot>;
  totals: Record<string, MetricTotalSnapshot>;
  coverage?: MetricCoverageNote;
  instagramDaily?: { attempts?: Record<string, string>; pendingViews: string[]; pendingInteractions: string[]; pendingDays: number };
  /** Set once the pre-audit daily rows of this network were flagged invalid. */
  legacyInvalidatedAt?: string;
  /** Set once follower counts a pre-audit sync copied onto historical dates were flagged unobserved. */
  followersBackfillInvalidatedAt?: string;
  /**
   * Day convention of this network's provider-reported daily rows. Set once rows that were labelled
   * with the UTC date of the period END were moved to the provider day that period covers.
   */
  providerDay?: { timeZone: string; label: 'period_covered'; relabelledAt: string; rowsMoved: number };
  /** Outcome of the most recent sync, kept apart from the measured values it could not refresh. */
  lastSync?: ChannelSyncStatus;
  /** Depth of the imported post inventory (ranking coverage). */
  postInventory?: PostInventoryState;
  /** Audience profile snapshots (following count, demographics, daily follower balance & profile activity). */
  audience?: NetworkAudienceSnapshot;
}

export interface AudienceDemographicBucket {
  label: string;
  value: number;
  pct: number;
}

export interface NetworkAudienceSnapshot {
  /** Provider account key this audience snapshot belongs to, preventing stale cross-account leaks. */
  accountId?: string | null;
  followingCount?: number | null;
  followingObservedAt?: string | null;
  /** Daily acquired/lost follower observations keyed by YYYY-MM-DD. */
  dailyFollowerBalance?: Record<string, { acquired: number | null; lost: number | null }>;
  /** Daily profile activity observations keyed by YYYY-MM-DD. */
  dailyProfileActivity?: Record<
    string,
    { profileViews: number | null; websiteClicks: number | null; pageVisits: number | null }
  >;
  demographics?: {
    observedAt: string;
    gender: AudienceDemographicBucket[];
    age: AudienceDemographicBucket[];
    countries: AudienceDemographicBucket[];
    cities: AudienceDemographicBucket[];
  } | null;
}

export interface ChannelSyncStatus {
  at: string;
  /** partial = at least one requested measurement was not returned; earlier values were kept. */
  status: 'complete' | 'partial';
  /** Measurements the provider did not return in this sync (e.g. 'followers', 'views'). */
  unavailable: string[];
}

export interface EvolutionPostRow {
  id: string;
  blogId: number;
  network: NetworkKey;
  title: string;
  publishedAt: string;
  format: string;
  /** Null = not measured by the provider for this post (never a proxy). Unit in `impressionsUnit`. */
  impressions: number | null;
  /** Unique accounts reached; null unless the provider measured it for this post. */
  reach: number | null;
  /** Derived per request on a comparable basis (`engagementBasis`); null when inputs are missing. */
  engagementRate: number | null;
  /** Link clicks; null unless the provider measured them for this post. */
  clicks: number | null;
  impressionsUnit?: 'impressions' | 'views' | null;
  interactions?: number | null;
  interactionKinds?: string[];
  followersAtSync?: number | null;
  engagementBasis?: 'reach' | 'followers' | null;
  engagementDenominator?: number | null;
  /** Provider endpoint the values came from. Absent on rows written before the metric audit. */
  metricsSource?: string;
  observedAt?: string;
  /** Provider account the post was published on (see metricAccounts). Absent on rows written before. */
  accountId?: string;
  /** Provider's own post ID: the identity a planner receipt and a later import share. */
  providerPostId?: string;
  /** Telegram message IDs are scoped to this destination chat. */
  telegramChatId?: string;
  /** Publication instant (ISO). `publishedAt` stays the UTC date for rows that only know a date. */
  publishedTime?: string;
  /** Planner post whose delivery created this publication, when it was published from the planner. */
  plannerPostId?: string;
  /** Content bucket for deep-dive separation (Posts vs Reels vs Stories vs Collabs). */
  contentKind?: 'post' | 'reel' | 'story' | 'collab';
  /** Public thumbnail/cover image URL returned by the provider, when available. */
  thumbnailUrl?: string | null;
  /** Permalink to the published item on the provider platform. */
  permalink?: string | null;
  /** Granular per-item interaction breakdown; null = not measured by the provider. */
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saved?: number | null;
  reposts?: number | null;
  replies?: number | null;
  /** Video / Reel playback measurements; null when not applicable or not returned. */
  durationSec?: number | null;
  avgWatchTimeSec?: number | null;
  totalWatchTimeSec?: number | null;
  retentionPct?: number | null;
  /** Story navigation measurements; null when not a story or not returned. */
  tapsBack?: number | null;
  tapsForward?: number | null;
  exits?: number | null;
  /** Co-author / collaborator handle when the item is a collab post. */
  collaboratorHandle?: string | null;
  /** Whether the post includes paid promotion views when reported separately by the provider. */
  promotedViews?: number | null;
}

export type EvolutionDeepDiveSectionKey =
  | 'community'
  | 'demographics'
  | 'account'
  | 'posts'
  | 'reels'
  | 'stories'
  | 'collabs'
  | 'hashtags'
  | 'competitors';

export interface EvolutionCommunityDailyPoint {
  date: string;
  followers: number | null;
  followersObserved: boolean;
  acquired: number | null;
  lost: number | null;
  postsCount: number;
  reelsCount: number;
  storiesCount: number;
  totalContent: number;
}

export interface EvolutionCommunitySection {
  followers: number | null;
  following: number | null;
  followersDelta: number | null;
  acquired: number | null;
  lost: number | null;
  totalContent: number;
  postsCount: number;
  reelsCount: number;
  storiesCount: number;
  cadence: {
    dailyFollowers: number | null;
    followersPerPost: number | null;
    dailyPosts: number;
    postsPerWeek: number;
  };
  dailySeries: EvolutionCommunityDailyPoint[];
}

export interface EvolutionDemographicsSection {
  available: boolean;
  observedAt: string | null;
  reason: string | null;
  gender: AudienceDemographicBucket[];
  age: AudienceDemographicBucket[];
  countries: AudienceDemographicBucket[];
  cities: AudienceDemographicBucket[];
}

export interface EvolutionAccountActivitySection {
  available: boolean;
  reason: string | null;
  profileViews: number | null;
  websiteClicks: number | null;
  pageVisits: number | null;
  dailySeries: Array<{
    date: string;
    profileViews: number | null;
    websiteClicks: number | null;
    pageVisits: number | null;
  }>;
}

export interface EvolutionContentDailyPoint {
  date: string;
  count: number;
  views: number | null;
  impressions: number | null;
  reach: number | null;
  avgReach: number | null;
  interactions: number | null;
  engagementRate: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  clicks: number | null;
}

export interface EvolutionContentGroup {
  kind: 'posts' | 'reels' | 'stories' | 'collabs';
  label: string;
  summary: {
    count: number;
    views: number | null;
    impressions: number | null;
    reach: number | null;
    avgReachPerItem: number | null;
    interactions: number | null;
    engagementRate: number | null;
    avgWatchTimeSec: number | null;
  };
  interactions: {
    likes: number | null;
    comments: number | null;
    saved: number | null;
    shares: number | null;
    reposts: number | null;
    clicks: number | null;
    replies: number | null;
  };
  cadence: {
    dailyLikes: number | null;
    likesPerItem: number | null;
    dailyComments: number | null;
    commentsPerItem: number | null;
    dailyItems: number;
  };
  typeBreakdown: Array<{ label: string; count: number; pct: number }>;
  dailySeries: EvolutionContentDailyPoint[];
  items: EvolutionPostRow[];
  /** Earliest brand-local YYYY-MM-DD captured in D1 archive (used on ephemeral Stories). */
  archivedSince?: string | null;
}

export interface EvolutionAutoHashtagRow {
  hashtag: string;
  postsCount: number;
  views: number | null;
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  avgEngagementRate: number | null;
}

export interface EvolutionCompareMetric {
  /** Full observed sums, separately from the matched values used for deltaPct. */
  observedCurrent?: number | null;
  observedPrevious?: number | null;
  comparedAccountDays?: number;
  expectedAccountDays?: number;
  unit?: 'impressions' | 'views' | 'pageviews';
  current: number | null;
  previous: number | null;
  deltaPct: number | null;
}

export interface EvolutionCompareSummary {
  dateFrom: string;
  dateTo: string;
  metrics: {
    impressions: EvolutionCompareMetric;
    reach: EvolutionCompareMetric;
    interactions: EvolutionCompareMetric;
    followers: EvolutionCompareMetric;
    contentCount: EvolutionCompareMetric;
  };
}

export interface EvolutionInsightHeatmapCell {
  /** 0 = Sunday .. 6 = Saturday in the brand's reporting timezone. */
  dayOfWeek: number;
  /** 0..5 representing 4-hour blocks: 00-04, 04-08, 08-12, 12-16, 16-20, 20-24. */
  hourBlock: number;
  count: number;
  avgScore: number | null;
  scoreUnit: 'reach' | 'views' | 'impressions' | 'interactions';
}

export interface EvolutionInsightOutlier {
  id: string;
  title: string;
  publishedAt: string;
  contentKind: 'post' | 'reel' | 'story' | 'collab';
  format: string;
  thumbnailUrl: string | null;
  permalink: string | null;
  metricLabel: string;
  value: number;
  medianBaseline: number;
  multiplier: number;
  reason: string;
}

export interface EvolutionExploreInsights {
  sampleSize: number;
  scoreUnit: 'reach' | 'views' | 'impressions' | 'interactions';
  medianScore: number | null;
  bestTimeHeatmap: EvolutionInsightHeatmapCell[];
  bestSlot: { dayLabel: string; hourRange: string; avgScore: number; count: number } | null;
  formatWinners: Array<{
    format: string;
    count: number;
    avgScore: number | null;
    avgEngagementRate: number | null;
    liftPct: number | null;
  }>;
  durationSweetSpot: Array<{
    bucket: '<15s' | '15-30s' | '30-60s' | '60s+';
    count: number;
    avgScore: number | null;
    avgRetentionPct: number | null;
  }>;
  hashtagLift: Array<{
    hashtag: string;
    postsCount: number;
    avgScore: number;
    liftPct: number | null;
  }>;
  outliers: {
    top: EvolutionInsightOutlier[];
    underperforming: EvolutionInsightOutlier[];
  };
  takeaways: string[];
}

export interface EvolutionDeepDiveData {
  coverageNotice?: string | null;
  connected: boolean;
  network: NetworkKey;
  networkLabel: string;
  accountHandle: string | null;
  brandName: string;
  interval: { dateFrom: string; dateTo: string; days: number };
  sections: EvolutionDeepDiveSectionKey[];
  community: EvolutionCommunitySection;
  demographics: EvolutionDemographicsSection;
  accountActivity: EvolutionAccountActivitySection;
  contentGroups: {
    posts: EvolutionContentGroup | null;
    reels: EvolutionContentGroup | null;
    stories: EvolutionContentGroup | null;
    collabs: EvolutionContentGroup | null;
  };
  autoHashtags: EvolutionAutoHashtagRow[];
  compare: EvolutionCompareSummary | null;
  exploreInsights: EvolutionExploreInsights;
}

/** What "published posts" of a period is made of. */
export interface PublicationBreakdown {
  /** plannerPosts + importedPosts. */
  posts: number;
  /** Planner posts with at least one successful delivery in the period (trashed posts included). */
  plannerPosts: number;
  /** Successful planner channel deliveries in the period. */
  plannerDeliveries: number;
  /** Posts published directly on a connected channel, known from the imported inventory only. */
  importedPosts: number;
  /** Distinct channel publications: planner deliveries and imported posts merged by provider post ID. */
  channelPublications: number;
  /** Channels whose imported post list does not reach back to the period start yet. */
  incompleteChannels: Array<{ network: NetworkKey; coveredFrom: string | null }>;
}

/** How far back the provider's post list has been read for one brand and channel. */
export interface PostInventoryState {
  /** Oldest publication instant covered without a gap; null until a page was read. */
  coveredFrom: string | null;
  /** Newest publication instant seen, to detect a gap between syncs. */
  newestSeen: string | null;
  /** Provider continuation for the next older page; null when none is pending. */
  cursor: string | null;
  /** True once the provider reported no further (older) page. */
  complete: boolean;
  /** Oldest instant still stored after retention trimmed this channel's rows. */
  retainedFrom?: string;
  updatedAt: string;
}

export interface HashtagTrack {
  id: string;
  blogId: number;
  hashtag: string;
  network: 'instagram' | 'twitter' | 'tiktok';
  postsCount: number;
  impressions: number;
  trackedAt: string;
}

/**
 * A tracked competitor profile. No connector measures competitor profiles, so every metric is
 * nullable: `null` means "no observation", never zero. A stored number (zero included) is a value
 * someone entered or a provider reported, and carries its source, as-of date and window.
 */
export interface CompetitorProfile {
  id: string;
  blogId: number;
  network: NetworkKey;
  handle: string;
  name: string;
  followers: number | null;
  postsCount: number | null;
  likesPerPost: number | null;
  engagementRate: number | null;
  /** `pending` = no observation exists; `manual` = entered by a user; `measured` = provider import. */
  status?: 'pending' | 'manual' | 'measured';
  source?: 'manual' | 'provider' | null;
  /** Calendar date (YYYY-MM-DD) the values were observed; null when unknown or pending. */
  asOf?: string | null;
  /** Window in days behind postsCount, likesPerPost and engagementRate; null when unknown or pending. */
  windowDays?: number | null;
  createdAt?: string;
}

export interface RealtimeOverview {
  connected: boolean;
  isSample?: boolean;
  trackingKey?: string;
  trackerUrl?: string;
  activeVisitors: number;
  pageViewsLast30m: number;
  topActivePages: Array<{ path: string; visitors: number }>;
  topReferrers: Array<{ source: string; visitors: number }>;
  countries: Array<{ country: string; code: string; visitors: number }>;
  /** Distinct known countries in the list window; the `countries` list is capped at eight. */
  activeCountries: number;
  /** Window of `activeVisitors`, in minutes. */
  activeWindowMinutes: number;
  /** Window of `pageViewsLast30m`, the three lists and `activeCountries`, in minutes. */
  listWindowMinutes: number;
}

export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  kind: 'system' | 'custom';
  sections: string[];
}

export interface ReportArchiveItem {
  id: string;
  blogId: number;
  title: string;
  templateId: string;
  format: 'PDF' | 'PPTX';
  dateFrom: string;
  dateTo: string;
  createdAt: string;
  status: 'READY' | 'GENERATING';
  summaryMetrics: {
    deliveryUnit?: 'impressions' | 'views' | 'pageviews';
    deliveryTotals?: Record<'impressions' | 'views' | 'pageviews', number | null>;
    impressions: number | null;
    reach: number | null;
    /** null = no account had a known opening balance, so no net change can be stated. */
    followersDelta: number | null;
    /** Planner posts with a successful delivery + posts published directly on connected channels. */
    postsPublished: number;
  };
  /** What `postsPublished` is made of, frozen at generation time. Absent on earlier reports. */
  publications?: PublicationBreakdown;
  /**
   * The daily rows exactly as rendered at generation time, frozen together with `summaryMetrics`
   * from the same calculation. Download renders this snapshot and never re-reads live data.
   * Absent on reports archived before the snapshot existed: their breakdown cannot be verified
   * against the stored headline, so it is omitted from the document.
   */
  dailyRows?: ReportArchiveDailyRow[];
  /**
   * The template's sections as resolved at generation time, frozen with the snapshot above: what
   * each section delivered (its printed rows) or why it is missing. Download renders these and
   * never re-reads live data. Absent on reports archived before sections were resolved.
   */
  sections?: ReportSectionSnapshot[];
}

export interface ReportSectionSnapshot {
  name: string;
  /** included = rendered from facts of the report's own window; unavailable = named, not rendered. */
  status: 'included' | 'unavailable';
  /** Why the section is unavailable, or what an included section had to leave out; null otherwise. */
  reason: string | null;
  /** The label / value lines the document prints for this section. */
  rows: Array<{ label: string; value: string }>;
  /** Campaign Spend & ROAS: the date window the campaign figures cover (always the report window). */
  window?: { since: string; until: string };
  /** Campaign Spend & ROAS: one row per currency, never added across currencies. */
  spendByCurrency?: Array<{
    currency: string | null;
    spend: number;
    impressions: number;
    clicks: number;
    /** null = no campaign of this currency reported conversions. */
    conversions: number | null;
    /** null = no campaign of this currency reported a purchase value. */
    revenue: number | null;
    /** Revenue / spend over the campaigns that reported revenue; null when none did. */
    roas: number | null;
    campaigns: number;
    revenueCampaigns: number;
  }>;
}

export interface ReportArchiveDailyRow {
  date: string;
  impressions: number | null;
  reach: number | null;
  /** null = no follower observation behind this day (rendered as n/a). */
  followers: number | null;
  clicks: number | null;
}

export interface StudioBlock {
  id: string;
  type: 'KPI_GRID' | 'LINE_CHART' | 'TOP_POSTS' | 'TEXT_BLOCK';
  title: string;
  content?: string;
}

export interface StudioReport {
  id: string;
  blogId: number;
  title: string;
  updatedAt: string;
  publicEnabled: boolean;
  shareToken?: string;
  blocks: StudioBlock[];
}

export interface CampaignDashboardItem {
  id: string;
  blogId: number;
  name: string;
  tag: string;
  startDate: string;
  endDate: string;
  postsCount: number;
  impressions: number;
  clicks: number;
  archived: boolean;
}

export interface InboxMessage {
  id: string;
  sender: 'contact' | 'operator';
  authorName: string;
  text: string;
  sentAt: string;
  deliveryStatus?: 'SENT' | 'FAILED';
  deliveryDetail?: string;
  externalMessageId?: string;
}

export type InboxChannelSubtype =
  | 'dm'
  | 'messenger'
  | 'comment'
  | 'story_reply'
  | 'story_mention'
  | 'review';

export type InboxHandoffStatus = 'BOT_READY' | 'NEEDS_HUMAN' | 'HUMAN_ACTIVE';

export interface InboxThread {
  id: string;
  blogId: number;
  network: NetworkKey;
  channelType: 'DM' | 'COMMENT' | 'REVIEW';
  channelSubtype?: InboxChannelSubtype;
  contactName: string;
  contactHandle: string;
  externalSenderId?: string | null;
  externalCommentId?: string | null;
  externalTargetId?: string | null;
  status: 'UNREAD' | 'PENDING' | 'RESOLVED';
  handoffStatus?: InboxHandoffStatus;
  handoffReason?: string | null;
  handoffAt?: string | null;
  hiddenSpam?: boolean;
  commentLiked?: boolean;
  updatedAt: string;
  messages: InboxMessage[];
}

export interface PostDeliveryResult {
  network: NetworkKey;
  status: 'PUBLISHED' | 'FAILED' | 'UNSUPPORTED' | 'UNCONFIRMED' | 'PROCESSING' | 'RETRY';
  providerJobId?: string;
  containerIds?: Record<string, string>;
  retryAt?: string;
  attempts?: number;
  detail: string;
  attemptedAt: string;
  providerPostId?: string;
  /** Destination provider account ID that confirmed this delivery receipt (prevents cross-account receipt reuse). */
  accountId?: string;
  /** Actual Telegram destination, which may override the credential's default chat. */
  telegramChatId?: string;
  contentRevision?: string;
  acceptedParts?: string[];
  acceptedAttachmentIds?: string[];
  unsupportedParts?: string[];
  threadPartIds?: string[];
  threadRootAttemptedAt?: string;
  storySlideIds?: string[];
  storyRootAttemptedAt?: string;
  /**
   * Confirmed PUBLISHED receipts for this destination from a DIFFERENT provider account than the
   * current result (kept as history after a reconnect). An unchanged retry to that earlier account
   * still skips its confirmed delivery; they are never reused as progress for another account.
   */
  supersededAccountReceipts?: PostDeliveryResult[];
}

export interface PlannerMediaItem {
  id?: string;
  url: string;
  type: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  title?: string;
  mimeType?: string;
  thumbnailUrl?: string;
  coverOffsetMs?: number;
  customThumbnail?: boolean;
  transcoded?: boolean;
  processingStatus?: string;
}

export type SocialPostFormat =
  | 'FEED'
  | 'REELS'
  | 'STORY'
  | 'CAROUSEL'
  | 'SHORT'
  | 'VIDEO'
  | 'PIN'
  | 'DOCUMENT'
  | 'THREAD';

export interface NetworkPostOverride {
  text?: string;
  firstComment?: string;
  title?: string;
  description?: string;
  boardId?: string;
  link?: string;
  privacyLevel?:
    | 'PUBLIC_TO_EVERYONE'
    | 'MUTUAL_FOLLOW_FRIENDS'
    | 'FOLLOWER_OF_CREATOR'
    | 'SELF_ONLY'
    | 'public'
    | 'unlisted'
    | 'private';
  mode?: 'DIRECT_POST' | 'DRAFT_INBOX';
  igPlacement?: 'FEED' | 'REELS' | 'STORY';
  fbPlacement?: 'FEED' | 'REELS' | 'STORY';
  postFormat?: SocialPostFormat;
  collaborators?: string[];
  isShort?: boolean;
  threadParts?: string[];
  threadDelaySeconds?: number;
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
  chatId?: string;
  parseMode?: 'HTML' | 'MarkdownV2';
  username?: string;
  embedTitle?: string;
  embedColor?: number;
}

export type PlannerIdeaStage = 'BACKLOG' | 'WRITING' | 'READY' | 'SCHEDULED';

export interface PlannerIdea {
  id: string;
  blogId: number;
  title: string;
  notes: string;
  pillar: string;
  stage: PlannerIdeaStage;
  targetNetworks: NetworkKey[];
  tags: string[];
  linkedPostId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerPost {
  id: string;
  blogId: number;
  scheduledAt: string;
  text: string;
  firstComment: string;
  media: PlannerMediaItem[];
  networks: NetworkKey[];
  status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'FAILED';
  notes: string;
  networkOverrides?: Partial<Record<NetworkKey, NetworkPostOverride>>;
  idempotencyKey?: string;
  deliveryResults?: PostDeliveryResult[];
  heldByBrandDelete?: boolean;
  approvedRevision?: string;
  receiptCheckpoint?: boolean;
  /** Server-stamped auth method of the request that created this post (never read from client input). */
  createdVia?: 'session' | 'api_token';
  /**
   * Server-stamped auth method of the last request that changed content or status. Posts last written
   * by an API token / AI agent are never dispatched by the scheduler without a human-approved revision.
   */
  lastEditedVia?: 'session' | 'api_token';
}

export interface DeletedPlannerPost extends PlannerPost {
  deletedAt: string;
}

export interface LibraryPostTemplate {
  id: string;
  blogId: number;
  title: string;
  text: string;
  networks: NetworkKey[];
  tags: string[];
  createdAt: string;
}

export interface FlowExecutionLog {
  id: string;
  triggeredBy: string;
  actionTaken: string;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  timestamp: string;
}

export type FlowTriggerType =
  | 'comment'
  | 'dm_keyword'
  | 'story_reply'
  | 'story_mention'
  | 'spam_guard';

export type FlowDelayPreset = 'instant' | 'casual' | 'human' | 'relaxed';

export type FlowKeywordMatchMode = 'contains' | 'word' | 'exact';

export type FlowPostScope = 'any' | 'specific';

export interface FlowDmButton {
  title: string;
  url: string;
}

export interface FlowQuickReplyButton {
  title: string;
  payload: string;
}

export interface StructuredFlowDmPayload {
  __voutionDm: 1;
  text: string;
  buttons?: FlowDmButton[];
  quickReplies?: FlowQuickReplyButton[];
}

export type FlowDeliveryStepKind = 'opening' | 'follow_gate' | 'follow_verify' | 'main';

export interface FlowContactStateRow {
  blogId: number;
  network: NetworkKey;
  senderId: string;
  flowId: string;
  stage: 'awaiting_opening_reply' | 'awaiting_follow_confirm' | 'completed';
  flowRevision: string;
  postId: string | null;
  fallbackKeyword: string | null;
  updatedAt: string;
  expiresAt: string;
}

export interface FlowContactTransition {
  state: FlowContactStateRow;
  expectedKey: string | null;
  clear: boolean;
}

export interface FlowDedupeRecordRow {
  flowId: string;
  dedupeKey: string;
  deliveryKey: string;
  state: 'PENDING' | 'SENT' | 'AMBIGUOUS';
  cooldownMinutes: number;
  reservedAt: string;
  sentAt: string | null;
  expiresAt: string | null;
}

export interface AutomationFlow {
  id: string;
  blogId: number;
  name: string;
  network: 'instagram' | 'tiktok' | 'facebook';
  triggerType?: FlowTriggerType;
  commentTrigger: 'all' | 'withKeywords';
  keywordMatchMode?: FlowKeywordMatchMode;
  keywords: string[];
  excludeKeywords?: string[];
  postScope?: FlowPostScope;
  targetPostIds?: string[];
  publicReplies: string[];
  dmText: string;
  dmButtons?: FlowDmButton[];
  openingDmEnabled?: boolean;
  openingDmText?: string;
  openingButtonText?: string;
  followUpText: string;
  buttonText: string;
  buttonUrl: string;
  requireFollow?: boolean;
  followPromptText?: string;
  delayPreset?: FlowDelayPreset;
  dedupePerUserPerPost?: boolean;
  cooldownMinutes?: number;
  /** Bounded map of "${senderId}:${postKey}" -> last sent ISO timestamp for per-user dedup/cooldown. */
  sentTracker?: Record<string, string>;
  autoHideSpam?: boolean;
  spamKeywords?: string[];
  autoLikeComment?: boolean;
  sendPublicReply?: boolean;
  status: 'ACTIVE' | 'PAUSED';
  executionsCount: number;
  executions: FlowExecutionLog[];
}

export interface KnowledgeBaseEntry {
  id: string;
  blogId: number;
  title: string;
  category: 'FAQ' | 'CATALOG' | 'POLICY' | 'PDF' | 'GENERAL';
  content: string;
  tags: string[];
  sourceFilename?: string | null;
  sourceMediaUrl?: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiReplyAgentConfig {
  enabled: boolean;
  tone: string;
  language: string;
  fallbackToHumanOnLowConfidence: boolean;
  handoffKeywords: string[];
  systemNotes: string;
  signature: string;
}

export interface FlowTemplate {
  id: string;
  name: string;
  description: string;
  network: 'instagram' | 'tiktok' | 'facebook';
  triggerType?: FlowTriggerType;
  commentTrigger: 'all' | 'withKeywords';
  keywordMatchMode?: FlowKeywordMatchMode;
  postScope?: FlowPostScope;
  keywords: string[];
  excludeKeywords?: string[];
  publicReplies: string[];
  dmText: string;
  dmButtons?: FlowDmButton[];
  openingDmEnabled?: boolean;
  openingDmText?: string;
  openingButtonText?: string;
  buttonText: string;
  requireFollow?: boolean;
  followPromptText?: string;
  delayPreset?: FlowDelayPreset;
  dedupePerUserPerPost?: boolean;
  cooldownMinutes?: number;
  autoHideSpam?: boolean;
  spamKeywords?: string[];
  autoLikeComment?: boolean;
  sendPublicReply?: boolean;
}

export interface ReviewTask {
  id: string;
  blogId: number;
  postId: string;
  postText: string;
  network: NetworkKey;
  networks?: NetworkKey[];
  firstComment?: string;
  media?: PlannerMediaItem[];
  networkOverrides?: Partial<Record<NetworkKey, NetworkPostOverride>>;
  scheduledAt: string;
  requesterEmail: string;
  assigneeEmail: string;
  direction: 'received' | 'sent';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewerNote: string;
  createdAt: string;
  submissionId?: string;
  contentRevision?: string;
  standalone?: boolean;
  stale?: boolean;
  staleReason?: string;
  decidedAt?: string;
  decidedBy?: string;
  /** True when submitted by an AI Agent via MCP approval queue. */
  requestedByAgent?: boolean;
  /** Set when the review request was submitted with an API token over REST (never a browser session). */
  requestedVia?: 'api_token';
  /** High-risk external write action gated behind human review. */
  actionKind?: 'publish_post' | 'inbox_reply' | 'ad_campaign_update';
  /** Immutable snapshot of non-post external write arguments reviewed by the human. */
  actionPayload?: {
    threadId?: string;
    threadAuthor?: string;
    replyText?: string;
    campaignId?: string;
    campaignName?: string;
    platform?: 'metaAds' | 'googleAds' | 'tiktokAds';
    nextStatus?: 'ACTIVE' | 'PAUSED';
    nextDailyBudget?: number;
  };
  /** SHA-256 hash of canonical actionPayload verified before execution. */
  actionPayloadHash?: string;
  /** Only a real browser session cookie can stamp 'human_session'; API tokens can never self-approve. */
  approvedVia?: 'human_session';
  /** Single-use execution timestamp set when the approved write action is dispatched. */
  consumedAt?: string;
  /** Active ad-campaign operation token recorded alongside consumedAt for clean retry/reconciliation. */
  pendingOpToken?: string;
  /** Evidence that the specific reserved attempt completed without an upstream write. */
  noWriteEvidence?: { claimIso: string; reservationDetail: string; opToken?: string };
  /** Human-readable result summary recorded upon execution. */
  executionDetail?: string;
}

export interface McpOAuthGrant {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  tokenEndpointAuthMethod?: 'none' | 'client_secret_basic' | 'client_secret_post';
  clientSecretHashPrefix?: string;
  scopes: string[];
  allowedBrandIds?: number[] | null;
  resource?: string | null;
  accessTokenHash: string;
  refreshTokenHash: string;
  previousRefreshTokenHash?: string | null;
  retiredRefreshTokenHashes?: string[];
  accessExpiresAt: string;
  refreshExpiresAt: string;
  createdAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  revokeReason?: string | null;
}

export interface McpOAuthUsedCode {
  jti: string;
  grantId: string;
  expMs: number;
}

export interface McpAuditEntry {
  id: string;
  at: string;
  tool: string;
  scope: string;
  blogId: number | null;
  status: 'ok' | 'denied' | 'error';
  authMethod: 'session' | 'api_token';
  detail: string;
}

export interface AutoListEntry {
  id: string;
  text: string;
  firstComment?: string;
  media?: Array<{
    url: string;
    type: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
    title?: string;
    thumbnailUrl?: string;
    coverOffsetMs?: number;
    customThumbnail?: boolean;
  }>;
  /** Set when the entry was added or rewritten with an API token; such entries are enqueued as DRAFT. */
  addedVia?: 'api_token';
}

export interface AutoList {
  id: string;
  blogId: number;
  name: string;
  active: boolean;
  networks: NetworkKey[];
  scheduleRule: string;
  postsCount: number;
  entries?: AutoListEntry[];
  cursor?: number;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  pausedByBrandDelete?: boolean;
  /** Server-stamped auth method of the last request that created or reconfigured this AutoList. */
  lastEditedVia?: 'session' | 'api_token';
}

export interface SmartLinkButton {
  counterId?: string;
  id: string;
  label: string;
  url: string;
  active: boolean;
  clicks: number;
}

export interface SmartLink {
  id: string;
  blogId: number;
  slug: string;
  title: string;
  description: string;
  theme: {
    backgroundColor: string;
    buttonColor: string;
    buttonTextColor: string;
  };
  buttons: SmartLinkButton[];
  views: number;
  /**
   * Clicks counted on buttons that were later removed from the link. They stay part of the link
   * total because their click events remain in Web analytics. Absent = no button was retired.
   */
  retiredClicks?: number;
}

export interface AdCampaignDailyPoint {
  /** Purchase attribution at the time this delivery was measured. */
  attributionWindow?: string;
  /** All conversion value, including leads. Never used as purchase revenue. */
  conversionValue?: number | null;
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number | null;
  revenue: number | null;
}

export interface AdCampaign {
  id: string;
  blogId: number;
  platform: 'metaAds' | 'googleAds' | 'tiktokAds';
  name: string;
  objective: string;
  status: 'ACTIVE' | 'PAUSED';
  dailyBudget: number;
  spend: number;
  impressions: number;
  clicks: number;
  /** Proven daily intervals, including days with no delivery, scoped to a provider account. */
  dailyCoverage?: Array<{ since: string; until: string }>;
  providerAccountId?: string;
  conversionValue?: number | null;
  revenueDefinition?: string;
  attributionWindow?: string;
  /** Conversions under `conversionDefinition`; null = the provider did not report conversions. */
  conversions: number | null;
  /** Purchase value in the campaign currency's major units; null = not reported. */
  revenue: number | null;
  /** Which single action type and window `conversions`/`revenue` were read from (imported rows). */
  conversionDefinition?: string;
  externalId?: string;
  source?: 'imported' | 'local';
  providerManageUrl?: string;
  currency?: string;
  currencyOffset?: number;
  /** Imported rows: the interval spend/impressions/clicks/conversions/revenue cover. */
  metricsWindow?: { since: string | null; until: string | null; preset: string };
  /** Daily per-campaign performance series imported from the provider for selectable windows (#124). */
  dailyMetrics?: AdCampaignDailyPoint[];
  /** When those metrics were read from the provider. */
  metricsAsOf?: string;
  /** Import generation that wrote the metrics. */
  importGeneration?: string;
  activeStatusOps?: string[];
  statusOverlapDetected?: boolean;
  activeBudgetOps?: string[];
  budgetOverlapDetected?: boolean;
  /**
   * Changes every time an update to this field is registered or recorded (a new random value
   * each time). A reconciliation compares it across its provider read and its save, so it never
   * applies a value it read before another update completed.
   */
  statusOpGeneration?: string;
  budgetOpGeneration?: string;
}

export interface AdGroup {
  id: string;
  blogId: number;
  campaignId: string;
  campaignName: string;
  platform: 'metaAds' | 'googleAds' | 'tiktokAds';
  name: string;
  bidStrategy: string;
  dailyBudget: number;
  spend: number;
  clicks: number;
  /** Acquisitions measured for this group; absent or null = not measured. */
  conversions?: number | null;
  /**
   * Stored value is not a measurement (rows were created with a literal 0). The API derives cost
   * per acquisition from spend and `conversions`; see services/adRatios.ts.
   */
  cpa: number | null;
  status: 'ACTIVE' | 'PAUSED';
}

export interface AdCreative {
  id: string;
  blogId: number;
  adGroupName: string;
  platform: 'metaAds' | 'googleAds' | 'tiktokAds';
  headline: string;
  format: 'Carousel' | 'Responsive Search' | 'Short Video';
  impressions: number;
  clicks: number;
  ctr: number;
  conversions: number;
  status: 'ACTIVE' | 'PAUSED';
}

export interface AdKeyword {
  id: string;
  blogId: number;
  keyword: string;
  matchType: 'EXACT' | 'PHRASE' | 'BROAD';
  /** The bid the user entered. A plan, not a measurement; null when none was entered. */
  targetCpc: number | null;
  /**
   * Observed performance. Only a provider keyword report may fill these (metricsSource
   * 'provider'); until then they are null: nothing was measured.
   */
  avgCpc: number | null;
  impressions: number | null;
  clicks: number | null;
  conversions: number | null;
  qualityScore: number | null;
  /** 'local' = created in Voution, no provider metrics. 'provider' = metrics from a keyword report. */
  metricsSource?: 'local' | 'provider';
  observedAt?: string;
  /** Legacy field (pre audit #120): the user-entered bid, formerly shown as "Avg CPC". */
  cpc?: number;
}

export interface AdRecommendation {
  id: string;
  blogId: number;
  platform: 'metaAds' | 'googleAds' | 'tiktokAds';
  title: string;
  impact: string;
  category: 'Budget' | 'Keywords' | 'Creative';
  applied: boolean;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'CLIENT_REVIEWER';
  kind: 'user' | 'team' | 'client';
  assignedBrands: number[];
  status: 'ACTIVE' | 'INVITED' | 'REVOKING';
  collaboratorUserId?: number;
}

export interface AgencySettings {
  id: string;
  organizationName: string;
  customDomain: string;
  defaultLocale: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  senderEmail: string;
  lastTestStatus: string | null;
}

export interface AffiliationState {
  referralCode: string;
  referralUrl: string;
  payoutEmail: string;
  commissionRatePct: number;
  clicks: number;
  signups: number;
  paidConversions: number;
  pendingCommissionUsd: number;
  paidCommissionUsd: number;
  payouts: Array<{
    id: string;
    date: string;
    amountUsd: number;
    status: 'PAID' | 'SCHEDULED';
  }>;
  pendingReferrerUserId?: number | null;
  referralCredited?: boolean;
}

export interface CouponItem {
  id: string;
  code: string;
  discountPct: number;
  planTarget: string;
  redemptions: number;
  maxRedemptions: number;
  active: boolean;
}

export interface InvoiceItem {
  id: string;
  orderId?: string | null;
  userId?: number | null;
  date: string;
  customerEmail: string;
  plan: string;
  amountUsd: number;
  status: 'PAID' | 'REFUNDED';
  createdAt?: string;
}

export interface AttributionEvent {
  id: string;
  visitorId: string;
  sessionId: string;
  type: 'session' | 'event' | 'telemetry';
  path: string;
  eventName: string;
  utmSource: string | null;
  utmMedium: string | null;
  referral: string | null;
  timestamp: string;
}

export interface AppNotification {
  id: string;
  blogId?: number;
  title: string;
  body: string;
  category: 'update' | 'unread';
  createdAt: string;
  read: boolean;
}

export interface BeeloftDatabase {
  user: UserProfile;
  brands: Brand[];
  metricsSeries: Record<string, Record<string, DailyMetricPoint[]>>;
  /** Per brand (blogId) and network: lifetime/rolling provider values kept apart from the daily series. */
  metricSnapshots?: Record<string, Record<string, NetworkMetricSnapshot>>;
  /** Per brand (blogId) and network: every provider account that has stored daily observations. */
  metricAccounts?: Record<string, Record<string, MetricAccountRecord[]>>;
  topPosts: EvolutionPostRow[];
  hashtags: HashtagTrack[];
  competitors: CompetitorProfile[];
  systemTemplates: ReportTemplate[];
  customTemplates: ReportTemplate[];
  reportsHistory: ReportArchiveItem[];
  studioReports: StudioReport[];
  campaignsDashboard: CampaignDashboardItem[];
  inboxThreads: InboxThread[];
  plannerPosts: PlannerPost[];
  deletedPosts: DeletedPlannerPost[];
  libraryPosts: LibraryPostTemplate[];
  plannerIdeas?: PlannerIdea[];
  flows: AutomationFlow[];
  flowTemplates: FlowTemplate[];
  knowledgeBase?: KnowledgeBaseEntry[];
  aiReplyConfigs?: Record<string, AiReplyAgentConfig>;
  reviewTasks: ReviewTask[];
  autolists: AutoList[];
  smartLinks: SmartLink[];
  adCampaigns: AdCampaign[];
  adGroups: AdGroup[];
  adCreatives: AdCreative[];
  adKeywords: AdKeyword[];
  adRecommendations: AdRecommendation[];
  teamMembers: TeamMember[];
  agencySettings: AgencySettings;
  affiliation: AffiliationState;
  coupons: CouponItem[];
  invoices: InvoiceItem[];
  attributionEvents: AttributionEvent[];
  notifications: AppNotification[];
  /** Bounded audit trail (latest 50) of AI Agent / MCP tool invocations. */
  mcpAuditLog?: McpAuditEntry[];
  /** OAuth 2.1 PKCE grants issued to external MCP clients (Claude, ChatGPT, Cursor, etc.). */
  mcpOAuthGrants?: McpOAuthGrant[];
  /** Short-lived consumed authorization code JTIs for single-use replay protection. */
  mcpOAuthUsedCodes?: McpOAuthUsedCode[];
}

export interface DataStore {
  get(): Promise<BeeloftDatabase>;
  persist(): Promise<void>;
}

export interface CookieOptions {
  path?: string;
  sameSite?: 'lax' | 'strict' | 'none';
  httpOnly?: boolean;
  secure?: boolean;
  maxAge?: number;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

export interface R2UploadedPartLike {
  partNumber: number;
  etag: string;
}

export interface R2MultipartUploadLike {
  readonly key: string;
  readonly uploadId: string;
  uploadPart(
    partNumber: number,
    value: ArrayBuffer | ArrayBufferView | Uint8Array | ReadableStream<Uint8Array> | string
  ): Promise<R2UploadedPartLike>;
  abort(): Promise<void>;
  complete(uploadedParts: R2UploadedPartLike[]): Promise<unknown>;
}

export interface R2ObjectBodyLike {
  body: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string };
  size: number;
  range?: { offset: number; length: number };
}

export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(
    key: string,
    options?: { range?: { offset: number; length?: number } }
  ): Promise<R2ObjectBodyLike | null>;
  delete(key: string): Promise<void>;
  createMultipartUpload?(
    key: string,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<R2MultipartUploadLike>;
  resumeMultipartUpload?(key: string, uploadId: string): R2MultipartUploadLike;
}

export interface WorkersAiLike {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface EdgeEnv {
  DB?: D1DatabaseLike;
  MEDIA_BUCKET?: R2BucketLike;
  MEDIA_SERVER_URL?: string;
  MEDIA_SERVER_SECRET?: string;
  AI?: WorkersAiLike;
  ALLOW_EPHEMERAL_MEMORY_FALLBACK?: string;
  PUBLIC_APP_URL?: string;
  TRUSTED_PROXY_IPS?: string;
  TRUST_CF_CONNECTING_IP?: string;
  ADMIN_BOOTSTRAP_TOKEN?: string;
  APP_ENCRYPTION_KEY?: string;
  APP_ENCRYPTION_KEY_PREVIOUS?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_IG_CONFIG_ID?: string;
  FACEBOOK_LOGIN_APP_ID?: string;
  FACEBOOK_LOGIN_APP_SECRET?: string;
  META_WEBHOOK_VERIFY_TOKEN?: string;
  META_GRAPH_API_VERSION?: string;
  /** Optional override for graph.instagram.com (Instagram Login); defaults to META_GRAPH_API_VERSION. */
  INSTAGRAM_GRAPH_API_VERSION?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  TIKTOK_ADS_APP_ID?: string;
  TIKTOK_ADS_APP_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_ADS_DEVELOPER_TOKEN?: string;
  GOOGLE_ADS_LOGIN_CUSTOMER_ID?: string;
  GOOGLE_ADS_API_VERSION?: string;
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  LINKEDIN_COMMUNITY_CLIENT_ID?: string;
  LINKEDIN_COMMUNITY_CLIENT_SECRET?: string;
  LINKEDIN_API_VERSION?: string;
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
  PINTEREST_APP_ID?: string;
  PINTEREST_APP_SECRET?: string;
  TWITCH_CLIENT_ID?: string;
  TWITCH_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  YOUTUBE_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_MODEL?: string;
  OPENAI_REASONING_EFFORT?: string;
  RESEND_API_KEY?: string;
  MAILCHANNELS_API_KEY?: string;
  SMTP_RELAY_URL?: string;
  EMAIL_FROM?: string;
  MIDTRANS_SERVER_KEY?: string;
  MIDTRANS_CLIENT_KEY?: string;
  MIDTRANS_IS_PRODUCTION?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_HOSTNAMES?: string;
  APP_REVISION?: string;
  NODE_ENV?: string;
  ALLOW_LOCAL_ORIGINS?: string;
  MEDIA_UPLOAD_TOKEN_SECRET?: string;
  ENABLE_WORKER_CRON?: string;
  MAX_SCHEDULE_LATENESS_HOURS?: string;
}

export class WorkspaceConflictError extends Error {
  readonly statusCode = 409;
  readonly userId: number;

  constructor(userId: number, message = 'Workspace was updated concurrently. Please retry.') {
    super(message);
    this.name = 'WorkspaceConflictError';
    this.userId = userId;
  }
}

export interface SaveUserOptions {
  /** Commit succeeds ONLY if this session hash is still active and unexpired for this user. */
  requireActiveSessionHash?: string;
  /** Atomically consumes this password_resets token (used=0, unexpired) together with the user update. */
  consumePasswordResetTokenHash?: string;
  /** Atomically revokes all password_resets rows for this user in the same guarded commit. */
  deleteAllPasswordResetsForUser?: boolean;
  /** Atomically upserts this OAuth credential row in the same transaction as the user workspace commit. */
  upsertOAuthCredential?: OAuthCredentialRow;
  /** Delete only the observed credential in the same versioned workspace commit. */
  disconnectCredential?: { blogId: number; network: NetworkKey; updatedAt: string | null };
  /** Commit succeeds ONLY if scheduled_posts still holds this claimToken for postId and userId. */
  requireScheduledPostClaim?: { postId: string; claimToken: string };
}

export class SavePreconditionError extends Error {
  readonly code: 'SESSION_REVOKED' | 'RESET_TOKEN_CONSUMED' | 'SCHEDULE_CLAIM_LOST';

  constructor(code: 'SESSION_REVOKED' | 'RESET_TOKEN_CONSUMED' | 'SCHEDULE_CLAIM_LOST', message?: string) {
    super(message || code);
    this.name = 'SavePreconditionError';
    this.code = code;
  }
}

export class TransientServiceError extends Error {
  readonly statusCode = 503;
  readonly code: string;

  constructor(message = 'Service temporarily unavailable. Please retry.', code = 'TRANSIENT_STORAGE_ERROR') {
    super(message);
    this.name = 'TransientServiceError';
    this.code = code;
  }
}

export interface UserAccountRow {
  userId: number;
  email: string;
  name: string;
  passwordHash: string;
  passwordSalt: string;
  apiToken: string;
  totpSecret: string | null;
  totpEnabled: boolean;
  plan: UserProfile['plan'];
  status: UserProfile['status'];
  emailVerified: boolean;
  verificationToken: string | null;
  role: 'ADMIN' | 'USER';
  workspace: BeeloftDatabase;
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRow {
  tokenHash: string;
  userId: number;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface PasswordResetRow {
  tokenHash: string;
  userId: number;
  expiresAt: string;
  used: boolean;
  createdAt: string;
}

export interface InvitationRow {
  token: string;
  ownerUserId: number;
  email: string;
  name: string;
  role: TeamMember['role'];
  kind: TeamMember['kind'];
  assignedBrands: number[];
  status: 'PENDING' | 'ACCEPTING' | 'ACCEPTED' | 'REVOKED';
  createdAt: string;
  memberId?: string | null;
}

export interface BrandIndexRow {
  blogId: number;
  userId: number;
  trackingKey: string;
  domain: string | null;
  updatedAt: string;
}

export interface WebEventRow {
  id: string;
  blogId: number;
  visitorId: string;
  sessionId: string;
  /**
   * Also records the producer: `dashboard` = the app's own SPA telemetry, `verification` = the
   * Connections test beacon, `telemetry` = product telemetry. Only `pageview`, `session`, `event`,
   * `click` and `smartlink_click` are production traffic (see services/webEventProducers.ts).
   */
  /** `machine` = a positively identified automated client; stored, never brand traffic. */
  /** `click` = a site event whose measured action is a click (outbound link, or a mapped conversion). */
  eventType:
    | 'session'
    | 'pageview'
    | 'event'
    | 'click'
    | 'telemetry'
    | 'smartlink_click'
    | 'dashboard'
    | 'verification'
    | 'machine';
  path: string;
  eventName: string;
  utmSource: string | null;
  utmMedium: string | null;
  referrer: string | null;
  countryCode: string | null;
  countryName: string | null;
  createdAt: string;
}

export interface OAuthStateRow {
  state: string;
  userId: number;
  blogId: number;
  network: NetworkKey;
  codeVerifier: string | null;
  redirectOrigin: string;
  createdAt: string;
}

export interface OAuthCredentialRow {
  blogId: number;
  userId: number;
  network: NetworkKey;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  accountId: string | null;
  accountHandle: string | null;
  updatedAt: string;
}

export interface MediaAssetRow {
  id: string;
  userId: number;
  blogId: number;
  r2Key: string;
  mimeType: string;
  sizeBytes: number;
  filename: string;
  dataBase64: string | null;
  createdAt: string;
}

export interface PaymentOrderRow {
  orderId: string;
  userId: number;
  plan: UserProfile['plan'];
  amountIdr: number;
  amountUsd: number;
  provider: 'midtrans' | 'stripe' | 'coupon_100';
  providerRef: string | null;
  checkoutUrl: string | null;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REVERSED';
  couponCode: string | null;
  createdAt: string;
  paidAt: string | null;
}

export type AiProviderMode = 'openai_compatible' | 'gemini';

export interface AiProviderAdminConfig {
  provider: AiProviderMode;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: string;
  apiKey?: string;
  updatedAt?: string;
}

export interface PlatformGlobalMeta {
  coupons: CouponItem[];
  invoices: InvoiceItem[];
  featureFlags: Record<string, boolean>;
  apiCallsToday: number;
  apiCallsDate: string;
  oauthAppConfig?: Partial<Record<OAuthAppProviderKey, OAuthAppSecretPair>>;
  aiProviderConfig?: AiProviderAdminConfig;
  /** Bounded map of Stripe payment_intent ID -> orderId for refund and dispute reconciliation. */
  stripePaymentIntentOrders?: Record<string, string>;
  /** App-scoped Meta user ID -> granted brand/network credentials for accurate Meta data-deletion resolution. */
  metaGrantorLinks?: Record<
    string,
    Array<{
      userId: number;
      blogId: number;
      network: NetworkKey;
      accountId: string;
      updatedAt: string;
    }>
  >;
  /** Outstanding Meta data-deletion requests (never evicted while PENDING). */
  metaDataDeletionPending?: Record<
    string,
    {
      confirmationCode: string;
      providerUserId: string;
      status: 'PENDING';
      requestedAt: string;
      updatedAt: string;
      /** Persisted before credential deletion so workspace disconnect cleanup survives transient save failures. */
      planId?: string;
      pendingDisconnects?: Array<{
        connectAttemptId?: string | null;
        accountId?: string | null;
        credentialUpdatedAt?: string | null;
        userId: number;
        blogId: number;
        network: NetworkKey;
      }>;
    }
  >;
  /** Bounded archive of resolved Meta data-deletion requests (and legacy map). */
  metaDataDeletionRequests?: Record<
    string,
    {
      confirmationCode: string;
      providerUserId: string;
      status: 'PENDING' | 'COMPLETED';
      requestedAt: string;
      updatedAt: string;
      completedAt?: string;
      resolutionNote?: string;
    }
  >;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
  /** Hits counted in the current window, rejected ones included. */
  count: number;
}

/** Collector requests rejected by a rate limit on one UTC day, as recorded by sparse checkpoints. */
export interface CollectDropDay {
  /** UTC calendar day, YYYY-MM-DD. */
  day: string;
  /** Lower bound of requests rejected by the per-IP limit. */
  ipLimited: number;
  /** Lower bound of requests rejected by the per-tracking-key limit. */
  keyLimited: number;
}

export interface PruneSummary {
  deletedSessions: number;
  deletedPasswordResets: number;
  deletedOAuthStates: number;
  deletedWebEvents: number;
  deletedRateLimits: number;
  /** Raw web events before this instant were materialised into daily-reconstructable facts, then removed. */
  webEventsFinalizedBefore?: string;
  /** More raw history is past retention than one bounded batch covers; the next run continues. */
  webRetentionBacklog?: boolean;
}

export interface ScheduledPostIndexRow {
  postId: string;
  userId: number;
  blogId: number;
  scheduledAt: string;
  status: 'SCHEDULED' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED' | 'RECONCILE_HOLD';
  claimedAt: string | null;
}

export interface AutoListScheduleIndexRow {
  autolistId: string;
  userId: number;
  blogId: number;
  nextRunAt: string;
}

export interface BrandMembershipRow {
  userId: number;
  ownerUserId: number;
  blogId: number;
  role: TeamMember['role'];
  createdAt: string;
}

export interface PendingFlowDeliveryRow {
  deliveryKey: string;
  userId: number;
  blogId: number;
  threadId: string;
  flowId: string;
  network: NetworkKey;
  senderId: string | null;
  commentId: string | null;
  contactHandle: string;
  triggerText: string;
  /** Always human-readable text so rollbacks to older workers never leak internal JSON envelopes. */
  dmPayload: string;
  /** Optional rich interactive payload stored out-of-band in flow_delivery_extensions. */
  structuredPayload?: StructuredFlowDmPayload | null;
  dedupeKey?: string | null;
  cooldownMinutes?: number;
  flowRevision?: string | null;
  stepKind?: FlowDeliveryStepKind | null;
  postId?: string | null;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'EXHAUSTED' | 'CANCELLED' | 'AMBIGUOUS';
  attempts: number;
  lastError: string | null;
  nextRetryAt: string;
  claimedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FlowDeliveryReceiptRow {
  deliveryKey: string;
  providerMessageId: string | null;
  deliveryDetail: string;
  deliveredText?: string | null;
  inboxRecorded: boolean;
  sentAt: string;
}

export interface DeletedBrandAdminEntry extends Brand {
  ownerUserId: number;
  ownerEmail: string;
  ownerName: string;
}

export interface MaintenanceStepSummary {
  pending: boolean;
  completed: boolean;
  scheduledPostsIndexed: number;
  autolistsIndexed: number;
  scrubbedWebEvents: number;
  scrubbedWorkspaces: number;
  invalidatedTokens: number;
  invalidationStatements?: number;
  pendingInvalidationsRemaining: number;
}

export interface RealtimeAggregation {
  /** Distinct visitors in the active window (five minutes). */
  activeVisitors: number;
  /** Page loads in the list window (30 minutes); same pageview definition as the daily series. */
  pageViewsLast30m: number;
  /** Top eight lists over the list window (30 minutes). */
  topActivePages: Array<{ path: string; visitors: number }>;
  topReferrers: Array<{ source: string; visitors: number }>;
  countries: Array<{ country: string; code: string; visitors: number }>;
  /** Distinct known countries in the list window, counted independently of the top-eight list. */
  activeCountries: number;
}

export type ChunkedCollectionKey =
  | 'plannerPosts'
  | 'deletedPosts'
  | 'inboxThreads'
  | 'threadMessages';

export interface UserHydrationOptions {
  chunks?: 'all' | 'none' | ChunkedCollectionKey[];
}

export interface PostInventoryDepth {
  network: NetworkKey;
  accountId: string | null;
  oldest: string;
  count: number;
}

export interface PlatformRepository {
  postInventoryDepth(blogId: number, network?: NetworkKey): Promise<PostInventoryDepth[]>;
  earliestStoryDay(blogId: number, network: NetworkKey, timezone: string, accountId?: string): Promise<string | null>;
  readonly driver: 'd1' | 'local-file' | 'memory';
  ensureReady(): Promise<void>;
  countUsers(): Promise<number>;
  listUsers(): Promise<Array<Pick<UserAccountRow, 'userId' | 'email' | 'name' | 'plan' | 'status' | 'role' | 'createdAt'>>>;
  getUserById(userId: number, options?: UserHydrationOptions): Promise<UserAccountRow | null>;
  getUserByEmail(email: string, options?: UserHydrationOptions): Promise<UserAccountRow | null>;
  getUserByApiToken(apiToken: string, options?: UserHydrationOptions): Promise<UserAccountRow | null>;
  getUserByVerificationToken(token: string): Promise<UserAccountRow | null>;
  allocateIds(): Promise<{ userId: number; blogId: number }>;
  allocateBlogId(): Promise<number>;
  saveUser(user: UserAccountRow, options?: SaveUserOptions): Promise<void>;

  createSession(session: SessionRow): Promise<void>;
  getSession(tokenHash: string): Promise<SessionRow | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteUserSessions(userId: number): Promise<void>;

  createPasswordReset(reset: PasswordResetRow): Promise<void>;
  getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null>;
  markPasswordResetUsed(tokenHash: string): Promise<void>;
  deleteUserPasswordResets(userId: number): Promise<void>;

  createInvitation(inv: InvitationRow, memberId?: string): Promise<void>;
  getInvitation(token: string): Promise<InvitationRow | null>;
  claimInvitationAcceptance(
    token: string,
    maxAgeMs?: number
  ): Promise<'claimed' | 'not_found' | 'already_accepted' | 'revoked' | 'expired' | 'in_progress'>;
  releaseInvitationClaim(token: string): Promise<void>;
  markInvitationAccepted(token: string): Promise<void>;
  revokeInvitation(token: string): Promise<void>;
  revokeInvitationsForMember(ownerUserId: number, memberId: string, email: string): Promise<number>;

  getBrandOwner(blogId: number): Promise<BrandIndexRow | null>;
  getBrandByTrackingKey(trackingKey: string): Promise<BrandIndexRow | null>;

  smartLinkCounts(userId: number, linkId: string, increment?: string): Promise<Map<string, number>>;
  getPublicSmartLinkOwner(slug: string): Promise<{ userId: number; blogId: number; linkId: string } | null>;
  getPublicStudioReportOwner(reportId: string): Promise<{ userId: number; blogId: number } | null>;

  insertWebEvent(ev: WebEventRow): Promise<void>;
  /**
   * Idempotent insert on the event's primary key: returns false, storing nothing, when a row with
   * the same id already exists (a re-delivered beacon).
   */
  insertWebEventOnce(ev: WebEventRow): Promise<boolean>;
  hasBrandWebEvents(blogId: number): Promise<boolean>;
  listWebEventsSince(blogId: number, sinceIso: string, limit?: number): Promise<WebEventRow[]>;
  /**
   * Number of production website / SmartLink events of a brand since `sinceIso`: one filtered count
   * with the same producer predicate as every other brand aggregate, never a capped sample.
   */
  countBrandWebEvents(blogId: number, sinceIso: string): Promise<number>;
  aggregateRealtimeWebEvents(
    blogId: number,
    since30mIso: string,
    since5mIso: string
  ): Promise<RealtimeAggregation>;
  /**
   * Daily website rows over [sinceIso, untilIso]. `daySegments` maps each event to its calendar day
   * in the brand's timezone (constant-offset runs of the interval); omitted = UTC days.
   */
  aggregateWebDailyMetrics(
    blogId: number,
    sinceIso: string,
    untilIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<DailyMetricPoint[]>;
  /**
   * Additive website facts materialised before their raw events were removed, per calendar day of
   * [sinceIso, untilExclusiveIso) under the same day mapping as `aggregateWebDailyMetrics`.
   */
  aggregateWebEventFacts(
    blogId: number,
    sinceIso: string,
    untilExclusiveIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<Array<{ date: string; impressions: number; interactions: number; clicks: number }>>;
  /** Since when website history is retained (raw or materialised). */
  getWebHistoryCoverage(): Promise<{ retainedFromIso: string | null }>;
  /**
   * Upserts a batch of post inventory rows into dedicated per-brand storage (outside the user
   * workspace JSON blob), preserving planner links and never letting an unmeasured receipt
   * overwrite measured metrics (#138).
   */
  upsertPostInventory(userId: number, rows: EvolutionPostRow[]): Promise<void>;
  /**
   * Lists stored post inventory rows for a brand (optionally filtered by network and ISO time
   * bounds), ordered newest publication first (#138).
   */
  listPostInventory(
    blogId: number,
    options?: { network?: NetworkKey; sinceIso?: string; untilIso?: string; limit?: number; allPages?: boolean }
  ): Promise<EvolutionPostRow[]>;
  listRecentBrandEvents(blogIds: number[], limit?: number): Promise<WebEventRow[]>;
  countUniqueVisitorsSince(blogId: number, sinceIso: string): Promise<number>;
  /** Distinct visitors over the whole interval (one aggregate), same event filter as the daily series. */
  countUniqueVisitorsInRange(blogId: number, sinceIso: string, untilIso: string): Promise<number>;
  listVisitorEvents(blogIds: number[], visitorId: string, limit?: number): Promise<WebEventRow[]>;

  saveOAuthState(row: OAuthStateRow): Promise<void>;
  consumeOAuthState(state: string): Promise<OAuthStateRow | null>;
  saveOAuthCredential(row: OAuthCredentialRow, expected?: OAuthCredentialRow): Promise<void>;
  getOAuthCredential(blogId: number, network: NetworkKey): Promise<OAuthCredentialRow | null>;
  listOAuthCredentialsByBlog(blogId: number): Promise<OAuthCredentialRow[]>;
  findOAuthCredentialByAccountId(
    network: NetworkKey,
    accountId: string
  ): Promise<OAuthCredentialRow | null>;
  listStaleOAuthCredentials(
    cutoffIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<Array<{ userId: number; blogId: number; network: NetworkKey; updatedAt: string }>>;
  touchOAuthCredentialSync(blogId: number, network: NetworkKey, syncedAtIso: string): Promise<void>;
  deleteOAuthCredential(blogId: number, network: NetworkKey): Promise<void>;

  listReconciliationHolds(userId: number): Promise<string[]>;
  listDueScheduledPosts(
    nowIso: string,
    options?: { onlyUserId?: number; staleSeconds?: number; limit?: number }
  ): Promise<ScheduledPostIndexRow[]>;
  claimScheduledPost(postId: string, staleSeconds?: number, ownerId?: number): Promise<string | null>;
  renewPublishClaim(postId: string, claimToken: string): Promise<boolean>;
  claimManualPostPublish(params: {
    postId: string;
    userId: number;
    blogId: number;
    scheduledAt: string;
    staleSeconds?: number;
  }): Promise<string | null>;
  finalizeScheduledPost(
    postId: string,
    claimToken: string,
    finalStatus: 'PUBLISHED' | 'FAILED' | 'SCHEDULED' | 'RECONCILE_HOLD',
    rescheduleAtIso?: string,
    expectedWorkspaceVersion?: number
  ): Promise<boolean>;
  /**
   * Gives a claim back when no workspace-versioned release could be made. The row's outcome is
   * taken from the post as committed at the moment of the release, in the same atomic step: a
   * post that is still SCHEDULED is released for the next tick (stored time kept), a PUBLISHED
   * post closes the row as PUBLISHED, and anything else (a held DRAFT, a removed post) retires it.
   * Returns the status written, or null when the claim was no longer held.
   */
  releaseScheduledPostClaimFromCommittedPost(
    postId: string,
    claimToken: string
  ): Promise<'PUBLISHED' | 'FAILED' | 'SCHEDULED' | null>;
  listDueAutoLists(
    nowIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<AutoListScheduleIndexRow[]>;
  listExpiredPlanUserIds(nowIso: string, onlyUserId?: number): Promise<number[]>;

  claimWebhookEvent(
    eventKey: string,
    network: NetworkKey,
    blogId: number,
    staleSeconds?: number
  ): Promise<boolean>;
  completeWebhookEvent(eventKey: string): Promise<void>;
  releaseWebhookEvent(eventKey: string): Promise<void>;

  enqueueFlowDeliveries(rows: PendingFlowDeliveryRow[]): Promise<number>;
  enqueueFlowDeliveriesAtomic(
    rows: PendingFlowDeliveryRow[], options?: { requireLiveBrand: boolean }
  ): Promise<{ enqueuedKeys: string[]; skippedDedupeKeys: string[] }>;
  listActiveFlowDedupeKeys(flowIds: string[], dedupeKey: string, nowIso: string): Promise<string[]>;
  upsertFlowContactState(row: FlowContactStateRow, sourceDeliveryKey: string): Promise<void>;
  listRecentContactDeliveries(
    blogId: number, network: NetworkKey, senderId: string, since: string
  ): Promise<PendingFlowDeliveryRow[]>;
  listFlowContactStates(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    nowIso: string
  ): Promise<FlowContactStateRow[]>;
  deleteFlowContactState(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    flowId: string
  ): Promise<void>;
  deleteFlowStateForFlow(flowId: string): Promise<void>;
  listDueFlowDeliveries(
    nowIso: string,
    options?: { deliveryKeys?: string[]; onlyUserId?: number; limit?: number; staleSeconds?: number }
  ): Promise<PendingFlowDeliveryRow[]>;
  claimFlowDelivery(deliveryKey: string, staleSeconds?: number): Promise<boolean>;
  completeFlowDelivery(deliveryKey: string): Promise<void>;
  recordFlowDeliverySent(params: {
    transition?: FlowContactTransition;
    deliveryKey: string;
    providerMessageId?: string;
    deliveryDetail: string;
    deliveredText?: string;
    sentAt: string;
  }): Promise<void>;
  markFlowDeliveryInboxRecorded(deliveryKey: string): Promise<void>;
  listUnrecordedFlowReceipts(options?: {
    onlyUserId?: number;
    limit?: number;
  }): Promise<Array<{ delivery: PendingFlowDeliveryRow; receipt: FlowDeliveryReceiptRow }>>;
  reconcileStaleFlowDeliveries(
    staleIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<{ markedAmbiguous: PendingFlowDeliveryRow[]; recoveredSent: number }>;
  getFlowDeliveryReceipt(deliveryKey: string): Promise<FlowDeliveryReceiptRow | null>;
  markFlowDeliveryAmbiguous(deliveryKey: string, reason: string): Promise<void>;
  cancelFlowDelivery(deliveryKey: string, reason: string): Promise<void>;
  cancelPendingFlowDeliveries(filter: {
    userId: number;
    blogId?: number;
    flowId?: string;
    reason: string;
  }): Promise<number>;
  failFlowDelivery(
    deliveryKey: string,
    error: string,
    nextRetryAt: string,
    exhausted: boolean,
    releaseDedupe?: boolean
  ): Promise<void>;

  listAllDeletedBrands(): Promise<DeletedBrandAdminEntry[]>;
  runMaintenanceStep(options?: {
    userBatchSize?: number;
    eventBatchSize?: number;
    maxPages?: number;
    maxWorkspaceMutations?: number;
    drainLimit?: number;
  }): Promise<MaintenanceStepSummary>;

  recordInvoice(invoice: InvoiceItem): Promise<void>;
  markInvoiceRefunded(orderId: string, fallbackInvoice?: InvoiceItem): Promise<void>;
  listInvoices(limit?: number): Promise<InvoiceItem[]>;
  listInvoicesPage(options?: { limit?: number; offset?: number }): Promise<{
    items: InvoiceItem[];
    total: number;
  }>;
  backfillDerivedIndexes(options?: { batchSize?: number }): Promise<{
    scheduledPosts: number;
    autolists: number;
    memberships: number;
    invoices: number;
    planExpiries: number;
    completed?: boolean;
  }>;
  scrubHistoricalTelemetry(options?: { batchSize?: number }): Promise<{
    scrubbedWebEvents: number;
    scrubbedWorkspaces: number;
    invalidatedTokens: number;
    pendingInvalidationsRemaining?: number;
  }>;

  grantBrandMemberships(rows: BrandMembershipRow[]): Promise<void>;
  grantBrandMembershipsAndMarkAccepted(token: string, rows: BrandMembershipRow[]): Promise<boolean>;
  listBrandMembershipsForUser(userId: number): Promise<BrandMembershipRow[]>;
  listBrandMembershipsByOwner(ownerUserId: number): Promise<BrandMembershipRow[]>;
  getBrandMembership(userId: number, blogId: number): Promise<BrandMembershipRow | null>;
  revokeBrandMembership(userId: number, blogId: number): Promise<void>;
  revokeBrandMembershipsByOwnerAndUser(ownerUserId: number, userId: number): Promise<void>;

  reserveMediaBytes(id: string, userId: number, size: number, expires: number): Promise<boolean>;
  releaseMediaHold(id: string): Promise<void>;
  saveMediaAsset(row: MediaAssetRow): Promise<void>;
  getMediaAsset(id: string): Promise<MediaAssetRow | null>;
  listMediaAssets(blogId: number): Promise<Array<Omit<MediaAssetRow, 'dataBase64'>>>;

  savePaymentOrder(row: PaymentOrderRow): Promise<void>;
  getPaymentOrder(orderId: string): Promise<PaymentOrderRow | null>;
  listUserPaymentOrders(userId: number): Promise<PaymentOrderRow[]>;
  claimPaymentOrderFulfillment(
    orderId: string,
    staleSeconds?: number,
    claimToken?: string
  ): Promise<'claimed' | 'already_paid' | 'already_reversed' | 'in_progress' | 'not_found'>;
  completePaymentOrderFulfillment(
    orderId: string,
    paidAt: string,
    claimToken?: string
  ): Promise<boolean>;
  failPendingPaymentOrder(orderId: string, status: 'FAILED' | 'EXPIRED'): Promise<string | null>;
  markPaymentOrderReversed(
    orderId: string
  ): Promise<{ couponCode: string | null; previousStatus: PaymentOrderRow['status'] | null }>;
  releasePaymentOrderFulfillment(orderId: string, claimToken?: string): Promise<void>;
  reserveCouponRedemption(params: {
    code: string;
    orderId: string;
    userId: number;
    maxRedemptions: number;
  }): Promise<{ reserved: boolean; count: number }>;
  releaseCouponRedemption(orderId: string): Promise<void>;
  countCouponRedemptions(code: string): Promise<number>;

  getGlobalMeta(): Promise<PlatformGlobalMeta>;
  saveGlobalMeta(meta: PlatformGlobalMeta): Promise<void>;
  updateGlobalMeta<T>(
    mutator: (meta: PlatformGlobalMeta) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>
  ): Promise<{ meta: PlatformGlobalMeta; value: T }>;
  incrementApiCallCounter(): Promise<number>;
  checkRateLimit(bucketKey: string, maxHits: number, windowSeconds: number): Promise<RateLimitResult>;
  /**
   * Adds `count` rate-limited collector requests to a brand's aggregate for one UTC day. Called at
   * sparse checkpoints only, never once per rejected beacon.
   */
  recordCollectDrops(blogId: number, day: string, reason: 'ip' | 'key', count: number): Promise<void>;
  /** Aggregated rate-limited collector requests of a brand for UTC days `dayFrom`..`dayTo` inclusive. */
  listCollectDrops(blogId: number, dayFrom: string, dayTo: string): Promise<CollectDropDay[]>;
  getRetentionPruneState(): Promise<{ lastPruneAt: string | null; deferredTicks: number }>;
  recordRetentionPruneDeferred(): Promise<void>;
  pruneExpiredRecords(webEventRetentionDays?: number): Promise<PruneSummary>;
}

export interface RouteRequest {
  method?: string;
  url?: string;
  body?: unknown;
  rawBody?: string;
  rawBytes?: Uint8Array;
  query?: unknown;
  params?: unknown;
  headers?: Record<string, string | undefined>;
  cookies?: Record<string, string | undefined>;
  ip?: string;
  /** True only when the immediate transport hop is a trusted reverse proxy or Cloudflare Edge. */
  isTrustedProxy?: boolean;
  /** True for in-process Fastify inject() test calls without a network socket. */
  isInjected?: boolean;
  countryCode?: string;
  origin?: string;
  env?: EdgeEnv;
}

export interface RouteReply {
  code(status: number): RouteReply;
  setCookie(name: string, val: string, opts?: CookieOptions): RouteReply;
  clearCookie(name: string, opts?: CookieOptions): RouteReply;
  header(key: string, val: string): RouteReply;
}

export type RouteHandler = (req: RouteRequest, reply: RouteReply) => Promise<unknown> | unknown;

export interface RouteRegistry {
  get(path: string, h: RouteHandler): void;
  post(path: string, h: RouteHandler): void;
  put(path: string, h: RouteHandler): void;
  patch(path: string, h: RouteHandler): void;
  delete(path: string, h: RouteHandler): void;
}

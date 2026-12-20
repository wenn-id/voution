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

export interface BrandSummary {
  blogId: number;
  userId?: number;
  name: string;
  timezone: string;
  currency: string;
  isSample: boolean;
  trackingKey?: string;
  websiteDomain?: string;
  connectionsCount: number;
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
  /** Website only: when the last Connections test beacon was accepted. Not traffic; never counted. */
  lastTestAt?: string | null;
}

export interface UserStatus {
  userId: number;
  email: string;
  name: string;
  registered: string;
  trialUsed: boolean;
  trialDays: number;
  trialActive?: boolean;
  trialEndsAt?: string | null;
  trialDaysRemaining?: number;
  plan: 'FREE' | 'STARTER' | 'ADVANCED' | 'ENTERPRISE_CUSTOM';
  status: 'ACTIVE' | 'SUSPENDED';
  emailVerified?: boolean;
  role?: 'ADMIN' | 'USER';
  validUntil: string;
  brandLimit: number;
  notificationPrefs?: {
    weeklyDigest: boolean;
    publishFailure: boolean;
  };
  features: Record<string, boolean>;
  brands: BrandSummary[];
}

export interface DailyMetricPoint {
  deliveries?: Record<'impressions' | 'views' | 'pageviews', number | null>;
  date: string;
  /** Null on a day of the interval without any stored observation (unknown, not zero). */
  impressions: number | null;
  reach: number | null;
  followers: number;
  interactions: number | null;
  clicks: number | null;
  /** False when nothing was measured for this day; its metric values are then null. */
  measured?: boolean;
  /** False when no selected account has a known audience count as of this date. */
  followersObserved?: boolean;
  /** Oldest observation date behind the carried-forward audience stock; null = unknown. */
  followersAsOf?: string | null;
  /** Website visitors observed on this day (a daily count, not an audience stock). */
  visitors?: number | null;
}

export interface EvolutionKpi {
  id: string;
  label: string;
  value: number | string;
  deltaText: string;
}

export interface EvolutionPostRow {
  id: string;
  blogId: number;
  network: NetworkKey;
  title: string;
  publishedAt: string;
  format: string;
  /** null = not measured by the provider for this post */
  impressions: number | null;
  reach: number | null;
  engagementRate: number | null;
  clicks: number | null;
  impressionsUnit?: 'impressions' | 'views' | null;
  interactions?: number | null;
  interactionKinds?: string[];
  followersAtSync?: number | null;
  engagementBasis?: 'reach' | 'followers' | null;
  engagementDenominator?: number | null;
  metricsSource?: string;
  observedAt?: string;
  accountId?: string;
  providerPostId?: string;
  /** Publication instant (ISO) when known. */
  publishedTime?: string;
  plannerPostId?: string;
  contentKind?: 'post' | 'reel' | 'story' | 'collab';
  thumbnailUrl?: string | null;
  permalink?: string | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saved?: number | null;
  reposts?: number | null;
  replies?: number | null;
  durationSec?: number | null;
  avgWatchTimeSec?: number | null;
  totalWatchTimeSec?: number | null;
  retentionPct?: number | null;
  tapsBack?: number | null;
  tapsForward?: number | null;
  exits?: number | null;
  collaboratorHandle?: string | null;
  promotedViews?: number | null;
}

export interface AudienceDemographicBucket {
  label: string;
  value: number;
  pct: number;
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
  dayOfWeek: number;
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

export interface EvolutionSummaryResponse {
  deliveryUnit?: 'impressions' | 'views' | 'pageviews';
  deliveryTotals?: Record<'impressions' | 'views' | 'pageviews', number | null>;
  connected: boolean;
  network: string;
  networkLabel?: string;
  accountHandle?: string | null;
  brandName: string;
  isSample: boolean;
  periodLabel: string;
  comparisonPeriodLabel: string;
  connectedCount?: number;
  kpis: EvolutionKpi[];
  series: DailyMetricPoint[];
  /** Days of the interval with / without a stored observation. */
  dayCoverage?: { days: number; measuredDays: number; unmeasuredDays: number } | null;
  /**
   * Impressions against the previous period, like for like: only channel-days measured in both
   * periods are compared. `subset` = the periods are not equally covered; `unavailable` = nothing comparable.
   */
  comparison?: {
    metric: 'impressions' | 'views' | 'pageviews';
    comparedAccountDays: number;
    expectedAccountDays: number;
    basis: 'full' | 'subset' | 'unavailable';
    changePct: number | null;
    currentValue: number;
    previousValue: number;
    comparedChannelDays: number;
    observedChannelDays: number;
    comparedDays: number;
    periodDays: number;
    currentOnlyChannelDays: number;
    previousOnlyChannelDays: number;
    channels: number;
    previousDateFrom: string;
    previousDateTo: string;
  };
  /** The resolved interval (inclusive calendar days) every figure of this response covers. */
  interval?: { dateFrom: string; dateTo: string; days: number };
  topPosts: EvolutionPostRow[];
  /** What the post list contains: posts published inside the selected dates (brand timezone). */
  topPostsBasis?: 'published_in_window';
  /** How far back each channel's post list was imported, against the start of the selected dates. */
  topPostsCoverage?: Array<{ network: string; status: 'complete' | 'partial' | 'unknown'; coveredFrom: string | null }>;
  /** Set while the ranking cannot cover the whole period yet. */
  topPostsNotice?: string | null;
  /** Per-metric import status of the selected channel ('unavailable' = not imported, shown as a dash). */
  metricAvailability?: Record<'impressions' | 'reach' | 'interactions' | 'clicks' | 'followers', 'imported' | 'unavailable'>;
  /** Connected channels whose metrics are excluded from the brand totals. */
  unavailableChannels?: Array<{ network: string; label: string; metrics: string[]; reason: string }>;
  /** Why some figures are unavailable; null when everything shown is imported. */
  analyticsNotice?: string | null;
  /** False when the channel is disconnected and only its stored history is shown. */
  connectionActive?: boolean;
  /** Provider accounts whose stored observations make up the figures of this window. */
  accounts?: Array<{
    network: string;
    accountId: string;
    handle: string | null;
    current: boolean;
    ambiguous: boolean;
    firstDate: string;
    lastDate: string;
  }>;
  accountFilter?: string | null;
  historicalNetworks?: string[];
  /** Daily reach can count the same account on multiple days. */
  reachBasis?: 'daily_sum' | 'provider_period_unique';
  providerPeriodReach?: { value: number; since: string; until: string; metric: string } | null;
  /** Calendar of the daily rows: brand timezone, plus channels reported in the provider's own days. */
  dayConvention?: { timeZone: string; providerDays: Array<{ network: string; timeZone: string; note: string }> };
  webUniqueVisitors?: { value: number | null; basis: 'period_distinct' | 'daily_sum' } | null;
  /** Where the website days come from (raw events, materialised facts, legacy snapshot) and what is not retained. */
  webCoverage?: {
    sources: { raw: number; finalized: number; partial: number; legacy_snapshot: number };
    reachUnavailableDays: number;
    visitorDates: string[];
    trackedClicks: number | null;
    unretainedDays: number;
    retainedFrom: string | null;
    rawRetentionDays: number;
  } | null;
  /**
   * Tracking requests the collector rejected by rate limit in the range (a lower bound, counted in
   * UTC days). Above zero means the website totals are incomplete.
   */
  webCollection?: { rejectedRequests: number; days: number } | null;
  /** Ad-network delivery, reported next to (never inside) the platform totals of the brand summary. */
  paidTotals?: { networks: string[]; impressions: number | null; reach: number | null; interactions: number | null; clicks: number | null } | null;
  /** UMKM Command Center: calendar-month goal pace, data-backed weekly action brief, and next best slot. */
  commandCenter?: BrandCommandCenter | null;
  /** Cross-Channel Mirror Comparison and Content Pillar Intelligence for the selected window. */
  contentIntelligence?: BrandContentIntelligence | null;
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

export interface HashtagTrack {
  id: string;
  blogId: number;
  hashtag: string;
  network: 'instagram' | 'twitter' | 'tiktok';
  /** Planner posts published on this network with exactly this hashtag, as of `computedAt`. */
  postsCount: number;
  /** Provider-measured impressions of those publications; null = none measured. */
  impressions: number | null;
  publications?: number;
  impressionsMeasuredPublications?: number;
  computedAt?: string;
  trackedAt: string;
}

export interface ReportTemplate {
  id: string;
  name: string;
  description: string;
  kind: 'system' | 'custom';
  sections: string[];
  /** Per section: whether the PDF can deliver it from stored facts, and why not when it cannot. */
  sectionSupport?: Array<{ name: string; supported: boolean; reason: string | null }>;
}

/** A template section as resolved for one generated report. */
export interface ReportSectionSnapshot {
  name: string;
  status: 'included' | 'unavailable';
  reason: string | null;
  rows: Array<{ label: string; value: string }>;
  window?: { since: string; until: string };
  spendByCurrency?: Array<{
    currency: string | null;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number | null;
    revenue: number | null;
    roas: number | null;
    campaigns: number;
    revenueCampaigns: number;
  }>;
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
    followersDelta: number | null;
    postsPublished: number;
  };
  /** What postsPublished is made of (planner posts vs posts published directly on a channel). */
  publications?: {
    posts: number;
    plannerPosts: number;
    plannerDeliveries: number;
    importedPosts: number;
    channelPublications: number;
    incompleteChannels: Array<{ network: string; coveredFrom: string | null }>;
  };
  dailyRows?: Array<{
    date: string;
    impressions: number;
    reach: number;
    followers: number | null;
    clicks: number;
  }>;
  /** The template's sections as resolved (and frozen) when the report was generated. */
  sections?: ReportSectionSnapshot[];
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
  contentRevision?: string;
  acceptedParts?: string[];
  acceptedAttachmentIds?: string[];
  unsupportedParts?: string[];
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

export interface MediaCapabilities {
  backend?: 'r2' | 'vps' | 'database';
  r2Bound: boolean;
  vpsBound?: boolean;
  multipartSupported: boolean;
  directUploadBaseUrl?: string | null;
  maxSingleUploadBytes: number;
  maxMultipartFileBytes: number;
  minMultipartPartBytes: number;
  recommendedChunkBytes: number;
  allowedMimeTypes: string[];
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
  /** Read-only, derived by the server: why this post cannot be published right now. */
  publishHold?: { code: string; networks: NetworkKey[]; reason: string };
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
  /** Set by the server when an API token wrote this entry; it only produces drafts until approved. */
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
  lastEditedVia?: 'session' | 'api_token';
}

export interface SmartLinkButton {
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

export interface AdCampaign {
  id: string;
  blogId: number;
  platform: 'metaAds' | 'googleAds' | 'tiktokAds';
  name: string;
  objective: string;
  status: 'ACTIVE' | 'PAUSED';
  dailyBudget: number;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  conversions: number | null;
  revenue: number | null;
  conversionDefinition?: string;
  conversionValue?: number | null;
  revenueDefinition?: string;
  attributionWindow?: string;
  externalId?: string;
  source?: 'imported' | 'local';
  providerManageUrl?: string;
  currency?: string;
  currencyOffset?: number;
  metricsWindow?: { since: string | null; until: string | null; preset: string };
  dailyMetrics?: Array<{
    date: string;
    spend: number;
    impressions: number;
    clicks: number;
    conversions: number | null;
    revenue: number | null;
  }>;
  metricsAsOf?: string;
  /**
   * current = from the last completed import; pending = written by an import still in progress;
   * stale = not returned by the last completed import; window_unknown = imported before windows
   * were stored; window_mismatch = no daily rows cover the requested window; local = a local plan.
   */
  metricsStatus?: 'current' | 'pending' | 'stale' | 'window_unknown' | 'window_mismatch' | 'local';
  /** Spend per click of this row; null = no click recorded. */
  cpc?: number | null;
  /** Spend per conversion of this row; null = conversions not reported or zero. */
  cpa?: number | null;
  /** Revenue per unit of spend of this row; null = no purchase value reported or nothing spent. */
  roas?: number | null;
}

export interface AdCampaignTotals {
  warnings?: string[];
  available?: boolean;
  spendByCurrency: Array<{
    /** null = the provider did not return a currency; never the brand's currency. */
    currency: string | null;
    spend: number;
    /** Clicks of the campaigns whose spend is in this row. */
    clicks: number;
    /** null = no click recorded for this spend. */
    cpc: number | null;
    revenue: number | null;
    revenueCampaigns?: number;
    revenueSpend?: number;
    roas: number | null;
    campaigns: number;
  }>;
  impressions: number | null;
  clicks: number | null;
  /** null when there are no clicks, or amounts of different currencies or windows would be divided. */
  avgCpc: number | null;
  avgCpcCurrency: string | null;
  avgCpcNote: string | null;
  /** null when amounts in different currencies or from different windows would be divided. */
  blendedRoas: number | null;
  blendedRoasNote: string | null;
  windows: Array<{ platform: string; since: string | null; until: string | null; preset: string; asOf: string | null }>;
  windowUnknownCampaigns: number;
  excluded: { pending: number; stale: number; windowMismatch?: number };
  requestedInterval?: { dateFrom: string; dateTo: string; days: number } | null;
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


export interface CompetitorProfile {
  id: string;
  blogId: number;
  network: NetworkKey;
  handle: string;
  name: string;
  /** null = not measured (no observation), never a measured zero. */
  followers: number | null;
  postsCount: number | null;
  likesPerPost: number | null;
  engagementRate: number | null;
  status: 'pending' | 'manual' | 'measured';
  source: 'manual' | 'provider' | null;
  asOf: string | null;
  windowDays: number | null;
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
  /** Distinct known countries in the list window; `countries` is capped at eight rows. */
  activeCountries: number;
  /** Window of `activeVisitors`, in minutes. */
  activeWindowMinutes: number;
  /** Window of the pageview count, the lists and `activeCountries`, in minutes. */
  listWindowMinutes: number;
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

export interface DeletedPlannerPost extends PlannerPost {
  deletedAt: string;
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
  autoHideSpam?: boolean;
  spamKeywords?: string[];
  autoLikeComment?: boolean;
  sendPublicReply?: boolean;
  status: 'ACTIVE' | 'PAUSED';
  executionsCount: number;
  executions: Array<{
    id: string;
    triggeredBy: string;
    actionTaken: string;
    status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
    timestamp: string;
  }>;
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

export interface AiReplyDraftResult {
  draftText: string;
  citations: Array<{ id: string; title: string; category: string; score: number; excerpt: string }>;
  confidence: 'high' | 'medium' | 'low';
  suggestHandoff: boolean;
  handoffReason: string | null;
  provider: 'workers-ai' | 'gemini' | 'openai' | 'knowledge-fallback';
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
  requestedByAgent?: boolean;
  actionKind?: 'publish_post' | 'inbox_reply' | 'ad_campaign_update';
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
  actionPayloadHash?: string;
  approvedVia?: 'human_session';
  consumedAt?: string;
  executionDetail?: string;
}

export interface McpOAuthGrantSummary {
  id: string;
  clientName: string;
  redirectUri: string;
  scopes: string[];
  allowedBrandIds: number[] | null;
  resource: string | null;
  accessExpiresAt: string;
  refreshExpiresAt: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
  active: boolean;
}

export interface McpOAuthAuthorizePreview {
  clientId: string;
  clientName: string;
  redirectUri: string;
  redirectHost?: string;
  clientVerified?: boolean;
  state: string | null;
  resource: string | null;
  requestedScopes: string[];
  ignoredScopes: string[];
  accountApprovedScopes: string[];
  scopeCatalog: McpScopeDefinition[];
  accessibleBrands: Array<{
    blogId: number;
    name: string;
    isShared: boolean;
    accessRole: string;
  }>;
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

export interface McpScopeDefinition {
  id: string;
  label: string;
  group: 'read' | 'safe_write' | 'approval_write';
  description: string;
  defaultEnabled: boolean;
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
  /** null = no acquisitions measured for this group yet. */
  cpa: number | null;
  /** Currency of the group's amounts (its parent campaign's); null = unknown. */
  currency: string | null;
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
  targetCpc: number | null;
  avgCpc: number | null;
  impressions: number | null;
  clicks: number | null;
  conversions: number | null;
  qualityScore: number | null;
  metricsSource: 'local' | 'provider';
  observedAt?: string;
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
  /** Planner posts published inside the dates with exactly this tag, as of `computedAt`. */
  postsCount: number;
  /** Provider-measured values of those publications; null = none measured (not zero). */
  impressions: number | null;
  clicks: number | null;
  publications?: number;
  impressionsMeasuredPublications?: number;
  clicksMeasuredPublications?: number;
  computedAt?: string;
  archived: boolean;
}

export interface BrandDetails {
  blogId: number;
  userId: number;
  name: string;
  timezone: string;
  currency: string;
  isSample: boolean;
  trackingKey?: string;
  websiteDomain?: string;
  engagementRatioMode: 'REACH' | 'FOLLOWERS';
  tags: string[];
  whiteLabel: {
    enabled: boolean;
    logoText: string;
    primaryColor: string;
    footerNote: string;
  };
  aiConfig: {
    tone: string;
    targetAudience: string;
    brandVoice: string;
    bannedWords: string;
  };
  integrations: {
    canva: boolean;
    googleDrive: boolean;
    slack: boolean;
    zapier: boolean;
    adobeExpress: boolean;
    lookerStudio: boolean;
  };
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'CLIENT_REVIEWER';
  kind: 'user' | 'team' | 'client';
  assignedBrands: number[];
  status: 'ACTIVE' | 'INVITED' | 'REVOKING';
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
}

export interface BackofficeOverview {
  usersList: Array<{
    userId: number;
    email: string;
    name: string;
    plan: string;
    status: string;
  }>;
  deletedBrands: Array<{
    blogId: number;
    name: string;
    ownerUserId?: number;
    ownerEmail?: string;
    ownerName?: string;
  }>;
  coupons: Array<{
    id: string;
    code: string;
    discountPct: number;
    planTarget: string;
    redemptions: number;
    maxRedemptions: number;
    active: boolean;
  }>;
  invoices: Array<{
    id: string;
    date: string;
    customerEmail: string;
    plan: string;
    amountUsd: number;
    status: string;
  }>;
  invoicesPagination?: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
  featureFlags: Record<string, boolean>;
  apiConsumption: {
    callsToday: number;
    quotaPerDay: number;
  };
  buildInfo: {
    version: string;
    referenceBuild: string;
    runtime: string;
  };
  readiness?: {
    d1Bound: boolean;
    r2Bound: boolean;
    aiBound: boolean;
    emailConfigured: boolean;
    webhookConfigured: boolean;
    billingProviders: {
      midtrans: boolean;
      stripe: boolean;
    };
    oauthConfiguredCount: number;
  };
}

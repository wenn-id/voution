import { migrateStoredFlows } from './flowMigration.js';
import { referrerHostSql } from '../services/referrerHost.js';
import {
  markInventoryIncomplete,
  mergePostRowPair,
  postInstant,
  postLocalDate,
  postInventoryKeyOf,
  providerPostIdOf
} from '../services/postInventory.js';
import { FACT_BUCKET_SQL, factBucketOf, resolveRetentionWindow } from '../services/webEventFacts.js';
import { localDaySqlExpr } from '../services/reportingDay.js';
import {
  BRAND_TRAFFIC_SQL,
  SOURCE_PAGE_PATH_SQL,
  UNKNOWN_COUNTRY_CODE,
  WEB_CLICK_SQL,
  WEB_INTERACTION_SQL,
  WEB_PAGEVIEW_SQL
} from '../services/webEventProducers.js';
import { COLLECT_DROP_RETENTION_DAYS, collectDropKey, collectDropPrefix, foldCollectDrops } from '../services/collectDrops.js';
import { resolveVpsMediaConfig } from '../services/media.js';
import type { CollectDropDay, EdgeEnv } from '../types.js';
import {
  decryptAtRest,
  decryptAtRestWithStatus,
  encryptAtRest,
  hashStoredToken,
  isEncryptedValue,
  isNonAuthenticableApiToken,
  isStoredTokenHash,
  MIN_ENCRYPTION_KEY_LENGTH,
  randomToken,
  sha256Hex,
  UNISSUED_API_TOKEN_PREFIX
} from '../security/crypto.js';
import { zonedLocalToUtcIso } from '../services/timezone.js';
import {
  extractExposedAuthTokensFromUrl,
  sanitizeTelemetryPath,
  sanitizeTelemetryReferrer
} from '../services/trackerScript.js';
import { runAtomicUserMutation } from './concurrency.js';
import {
  SavePreconditionError,
  WorkspaceConflictError,
  type AutoListScheduleIndexRow,
  type BrandIndexRow,
  type BrandMembershipRow,
  type ChunkedCollectionKey,
  type D1DatabaseLike,
  type SaveUserOptions,
  type DailyMetricPoint,
  type DeletedBrandAdminEntry,
  type EvolutionPostRow,
  type FlowContactStateRow,
  type FlowContactTransition,
  type FlowDeliveryReceiptRow,
  type FlowDeliveryStepKind,
  type StructuredFlowDmPayload,
  type InboxMessage,
  type InvitationRow,
  type InvoiceItem,
  type MaintenanceStepSummary,
  type MediaAssetRow,
  type NetworkKey,
  type OAuthAppProviderKey,
  type OAuthCredentialRow,
  type OAuthStateRow,
  type PasswordResetRow,
  type PaymentOrderRow,
  type PendingFlowDeliveryRow,
  type PlatformGlobalMeta,
  type PlatformRepository,
  type PostInventoryDepth,
  type PruneSummary,
  type RateLimitResult,
  type RealtimeAggregation,
  type ScheduledPostIndexRow,
  type SessionRow,
  type TeamMember,
  type UserAccountRow,
  type UserHydrationOptions,
  type WebEventRow
} from '../types.js';

const READY_PROMISES = new WeakMap<D1DatabaseLike, Promise<void>>();
const BACKFILL_META_KEY = 'index_backfill_v4';
const DEFAULT_INVITATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const COLLECTION_CHUNK_TARGET_BYTES = 400_000;
const MESSAGE_CHUNK_TARGET_BYTES = 350_000;
const HYDRATE_CHUNK_PAGE_SIZE = 16;
const MAX_SQL_IN_PARAMS = 80;
const INLINE_INIT_USER_LIMIT = 10;
const INLINE_INIT_EVENT_LIMIT = 50;
const INLINE_INIT_MAX_WORKSPACE_MUTATIONS = 2;
const INLINE_INIT_DRAIN_LIMIT = 5;

const REQUIRED_SCHEMA_TABLES = [
  'users',
  'user_revisions',
  'user_collection_chunks',
  'user_thread_message_chunks',
  'flow_delivery_receipts',
  'pending_token_invalidations',
  'invoices',
  'scheduled_posts',
  'autolist_schedules',
  'brand_memberships',
  'user_plan_expiries',
  'pending_flow_deliveries'
] as const;

interface HydratedChunkState {
  wasChunked: boolean;
  hydratedCollections: Set<ChunkedCollectionKey>;
  collections: {
    plannerPosts: string[];
    deletedPosts: string[];
    inboxThreads: string[];
  };
  threadMessages?: Map<string, string[]>;
}

const HYDRATED_CHUNK_STATE = new WeakMap<UserAccountRow, HydratedChunkState>();

function chunkArray<T>(items: T[], chunkSize = MAX_SQL_IN_PARAMS): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, chunkSize);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function resolveRequestedCollections(options?: UserHydrationOptions): Set<ChunkedCollectionKey> {
  const mode = options?.chunks ?? 'all';
  if (mode === 'none') return new Set();
  if (mode === 'all') {
    return new Set(['plannerPosts', 'deletedPosts', 'inboxThreads', 'threadMessages']);
  }
  const set = new Set<ChunkedCollectionKey>(mode);
  if (set.has('threadMessages')) {
    set.add('inboxThreads');
  }
  return set;
}

interface BackfillCheckpoint {
  indexLastUserId: number;
  indexCompleted: boolean;
  invoicesMigrated: boolean;
  scrubLastEventId: string;
  scrubEventsCompleted: boolean;
  scrubLastUserId: number;
  scrubWorkspacesCompleted: boolean;
  completed: boolean;
  completedAt?: string;
}

function defaultBackfillCheckpoint(): BackfillCheckpoint {
  return {
    indexLastUserId: 0,
    indexCompleted: false,
    invoicesMigrated: false,
    scrubLastEventId: '',
    scrubEventsCompleted: false,
    scrubLastUserId: 0,
    scrubWorkspacesCompleted: false,
    completed: false
  };
}

function packCollectionChunks<T>(items: T[], maxBytes = COLLECTION_CHUNK_TARGET_BYTES): string[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let bucket: string[] = [];
  let bucketBytes = 2; // "[]"

  for (const rawItem of items) {
    const serialized = JSON.stringify(rawItem);
    const itemBytes = encoder.encode(serialized).byteLength;

    const extra = bucket.length > 0 ? itemBytes + 1 : itemBytes;
    if (bucket.length > 0 && bucketBytes + extra > maxBytes) {
      chunks.push(`[${bucket.join(',')}]`);
      bucket = [serialized];
      bucketBytes = 2 + itemBytes;
    } else {
      bucket.push(serialized);
      bucketBytes += extra;
    }
  }
  if (bucket.length > 0) {
    chunks.push(`[${bucket.join(',')}]`);
  }
  return chunks;
}

function packMessagePages(
  messages: InboxMessage[],
  maxBytes = MESSAGE_CHUNK_TARGET_BYTES
): Array<{ payloadJson: string; firstMessageId: string | null; lastMessageId: string | null }> {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const encoder = new TextEncoder();
  const pages: Array<{ payloadJson: string; firstMessageId: string | null; lastMessageId: string | null }> = [];
  let bucket: string[] = [];
  let bucketBytes = 2;
  let firstId: string | null = null;
  let lastId: string | null = null;

  for (const msg of messages) {
    const serialized = JSON.stringify(msg);
    const msgBytes = encoder.encode(serialized).byteLength;
    const extra = bucket.length > 0 ? msgBytes + 1 : msgBytes;

    if (bucket.length > 0 && bucketBytes + extra > maxBytes) {
      pages.push({
        payloadJson: `[${bucket.join(',')}]`,
        firstMessageId: firstId,
        lastMessageId: lastId
      });
      bucket = [serialized];
      bucketBytes = 2 + msgBytes;
      firstId = msg.id ?? null;
      lastId = msg.id ?? null;
    } else {
      if (bucket.length === 0) firstId = msg.id ?? null;
      bucket.push(serialized);
      bucketBytes += extra;
      lastId = msg.id ?? null;
    }
  }

  if (bucket.length > 0) {
    pages.push({
      payloadJson: `[${bucket.join(',')}]`,
      firstMessageId: firstId,
      lastMessageId: lastId
    });
  }
  return pages;
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    api_token TEXT NOT NULL UNIQUE,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    plan TEXT NOT NULL DEFAULT 'FREE',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    email_verified INTEGER NOT NULL DEFAULT 0,
    verification_token TEXT,
    role TEXT NOT NULL DEFAULT 'USER',
    workspace_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
  `CREATE INDEX IF NOT EXISTS idx_users_api_token ON users(api_token)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    ip TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invitations (
    token TEXT PRIMARY KEY,
    owner_user_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    assigned_brands_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS brands_index (
    blog_id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    tracking_key TEXT NOT NULL UNIQUE,
    domain TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_brands_tracking_key ON brands_index(tracking_key)`,
  `CREATE TABLE IF NOT EXISTS public_smartlinks (
    slug TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    link_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS public_studio_reports (
    report_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS web_events (
    id TEXT PRIMARY KEY,
    blog_id INTEGER NOT NULL,
    visitor_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    path TEXT NOT NULL,
    event_name TEXT NOT NULL,
    utm_source TEXT,
    utm_medium TEXT,
    referrer TEXT,
    country_code TEXT,
    country_name TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_web_events_blog_time ON web_events(blog_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    network TEXT NOT NULL,
    code_verifier TEXT,
    redirect_origin TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS oauth_credentials (
    blog_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    network TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TEXT,
    account_id TEXT,
    account_handle TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (blog_id, network)
  )`,
  `CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    r2_key TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    filename TEXT NOT NULL,
    data_base64 TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS payment_orders (
    order_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    plan TEXT NOT NULL,
    amount_idr INTEGER NOT NULL,
    amount_usd REAL NOT NULL,
    provider TEXT NOT NULL,
    provider_ref TEXT,
    checkout_url TEXT,
    status TEXT NOT NULL,
    coupon_code TEXT,
    created_at TEXT NOT NULL,
    paid_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS platform_meta (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS id_sequences (
    name TEXT PRIMARY KEY,
    current_value INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_web_events_visitor ON web_events(visitor_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_web_events_created ON web_events(created_at)`,
  `CREATE TABLE IF NOT EXISTS web_event_facts (
    blog_id INTEGER NOT NULL,
    bucket TEXT NOT NULL,
    impressions INTEGER NOT NULL DEFAULT 0,
    interactions INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    finalized_at TEXT NOT NULL,
    PRIMARY KEY (blog_id, bucket)
  )`,
  `CREATE TABLE IF NOT EXISTS post_inventory (
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    network TEXT NOT NULL,
    post_key TEXT NOT NULL,
    provider_post_id TEXT,
    account_id TEXT,
    published_time TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (blog_id, network, post_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_post_inventory_brand_time ON post_inventory(blog_id, published_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_post_inventory_brand_net_time ON post_inventory(blog_id, network, published_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at)`,
  `CREATE TABLE IF NOT EXISTS user_revisions (
    user_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 1,
    write_token TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS daily_api_counters (
    day TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS coupon_redemptions (
    order_id TEXT PRIMARY KEY,
    coupon_code TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_code ON coupon_redemptions(coupon_code)`,
  `CREATE TABLE IF NOT EXISTS billing_fulfillment_locks (
    order_id TEXT PRIMARY KEY,
    claim_token TEXT NOT NULL,
    claimed_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_posts (
    post_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    scheduled_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED',
    claimed_at TEXT,
    claim_token TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, post_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at)`,
  `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_user ON scheduled_posts(user_id, status)`,
  `CREATE TABLE IF NOT EXISTS user_plan_expiries (
    user_id INTEGER PRIMARY KEY,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_plan_expiries_at ON user_plan_expiries(expires_at)`,
  `CREATE TABLE IF NOT EXISTS processed_webhook_events (
    event_key TEXT PRIMARY KEY,
    network TEXT NOT NULL,
    blog_id INTEGER NOT NULL,
    received_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_processed_webhook_received ON processed_webhook_events(received_at)`,
  `CREATE TABLE IF NOT EXISTS brand_memberships (
    user_id INTEGER NOT NULL,
    owner_user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, blog_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_brand_memberships_owner ON brand_memberships(owner_user_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_credentials_account ON oauth_credentials(network, account_id)`,
  `CREATE TABLE IF NOT EXISTS autolist_schedules (
    autolist_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    next_run_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, autolist_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_autolist_schedules_due ON autolist_schedules(active, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    order_id TEXT UNIQUE,
    user_id INTEGER,
    date TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    plan TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'PAID',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS invitation_links (
    member_id TEXT PRIMARY KEY,
    owner_user_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invitation_links_owner ON invitation_links(owner_user_id, token)`,
  `CREATE TABLE IF NOT EXISTS webhook_event_completions (
    event_key TEXT PRIMARY KEY,
    completed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webhook_completions_at ON webhook_event_completions(completed_at)`,
  `CREATE TABLE IF NOT EXISTS pending_token_invalidations (
    dedup_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pending_flow_deliveries (
    delivery_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    thread_id TEXT NOT NULL,
    flow_id TEXT NOT NULL,
    network TEXT NOT NULL,
    sender_id TEXT,
    comment_id TEXT,
    contact_handle TEXT NOT NULL,
    trigger_text TEXT NOT NULL,
    dm_payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_retry_at TEXT NOT NULL,
    claimed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pending_flow_deliveries_due ON pending_flow_deliveries(status, next_retry_at)`,
  `CREATE TABLE IF NOT EXISTS user_collection_chunks (
    user_id INTEGER NOT NULL,
    collection TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, collection, chunk_index)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_collection_chunks_lookup ON user_collection_chunks(user_id, collection, chunk_index)`,
  `CREATE TABLE IF NOT EXISTS user_thread_message_chunks (
    user_id INTEGER NOT NULL,
    thread_id TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    first_message_id TEXT,
    last_message_id TEXT,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, thread_id, chunk_index)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_thread_msg_chunks_lookup ON user_thread_message_chunks(user_id, thread_id, chunk_index)`,
  `CREATE TABLE IF NOT EXISTS flow_delivery_receipts (
    delivery_key TEXT PRIMARY KEY,
    provider_message_id TEXT,
    delivery_detail TEXT NOT NULL,
    inbox_recorded INTEGER NOT NULL DEFAULT 0,
    sent_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_flow_delivery_receipts_unrecorded ON flow_delivery_receipts(inbox_recorded, sent_at)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_invitations_email ON invitations(email)`,
  `CREATE INDEX IF NOT EXISTS idx_brands_user ON brands_index(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_media_blog ON media_assets(blog_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_users_verification_token ON users(verification_token) WHERE verification_token IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_public_smartlinks_user ON public_smartlinks(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_public_studio_reports_user ON public_studio_reports(user_id)`
];

const HARDENING_INDEX_NAMES = [
  'idx_users_verification_token',
  'idx_public_smartlinks_user',
  'idx_public_studio_reports_user'
];

const HARDENING_INDEX_STATEMENTS = [
  `CREATE INDEX IF NOT EXISTS idx_users_verification_token ON users(verification_token) WHERE verification_token IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_public_smartlinks_user ON public_smartlinks(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_public_studio_reports_user ON public_studio_reports(user_id)`
];

function defaultGlobalMeta(): PlatformGlobalMeta {
  return {
    coupons: [
      {
        id: 'cpn-launch',
        code: 'LAUNCH20',
        discountPct: 20,
        planTarget: 'STARTER',
        redemptions: 0,
        maxRedemptions: 250,
        active: true
      }
    ],
    invoices: [],
    featureFlags: {
      HIDE_HASHTAG_TRACKER: false,
      ENABLE_AI_TEXT: true,
      ENABLE_STUDIO: true,
      ENABLE_FLOWS: true,
      ENABLE_BACKOFFICE: true
    },
    apiCallsToday: 0,
    apiCallsDate: new Date().toISOString().slice(0, 10)
  };
}

async function mapUserRow(
  raw: Record<string, unknown>,
  encryptionKey?: string,
  previousEncryptionKeys: string[] = []
): Promise<UserAccountRow> {
  const workspace = JSON.parse(String(raw.workspace_json));
  migrateStoredFlows(workspace.flows);
  const rawTotp = raw.totp_secret ? String(raw.totp_secret) : null;
  const totpSecret = rawTotp
    ? await decryptAtRest(rawTotp, encryptionKey, previousEncryptionKeys)
    : null;
  const emailVerified = Boolean(raw.email_verified);
  if (emailVerified) {
    workspace.user.emailEverVerified = true;
  }
  return {
    userId: Number(raw.user_id),
    email: String(raw.email),
    name: String(raw.name),
    passwordHash: String(raw.password_hash),
    passwordSalt: String(raw.password_salt),
    apiToken: String(raw.api_token),
    totpSecret,
    totpEnabled: Boolean(raw.totp_enabled),
    plan: String(raw.plan) as UserAccountRow['plan'],
    status: String(raw.status) as UserAccountRow['status'],
    emailVerified,
    verificationToken: raw.verification_token ? String(raw.verification_token) : null,
    role: String(raw.role) === 'ADMIN' ? 'ADMIN' : 'USER',
    workspace,
    version: Number(raw.row_version ?? raw.version ?? 0),
    createdAt: String(raw.created_at),
    updatedAt: String(raw.updated_at)
  };
}

// SQL equivalent of stepKey in flowSteps.ts.
const CONTACT_STEP_SQL = "'step:' || json_array(sender_id, post_id, stage, flow_revision, updated_at)";

export class D1PlatformRepository implements PlatformRepository {
  readonly driver = 'd1' as const;
  private encryptionKey?: string;
  private previousEncryptionKeys: string[];
  private requireEncryptionKey: boolean;

  constructor(
    private readonly db: D1DatabaseLike,
    options?: {
      encryptionKey?: string;
      previousEncryptionKeys?: string[];
      requireEncryptionKey?: boolean;
    }
  ) {
    this.encryptionKey = options?.encryptionKey?.trim() || undefined;
    this.previousEncryptionKeys = (options?.previousEncryptionKeys ?? [])
      .map((k) => k.trim())
      .filter(Boolean);
    this.requireEncryptionKey = Boolean(options?.requireEncryptionKey);
  }

  setEncryptionKey(key?: string): void {
    const clean = key?.trim();
    if (clean) {
      if (this.encryptionKey && this.encryptionKey !== clean && !this.previousEncryptionKeys.includes(this.encryptionKey)) {
        this.previousEncryptionKeys.unshift(this.encryptionKey);
      }
      this.encryptionKey = clean;
    }
  }

  setPreviousEncryptionKeys(keys: string[]): void {
    this.previousEncryptionKeys = keys.map((k) => k.trim()).filter(Boolean);
  }

  setRequireEncryptionKey(required: boolean): void {
    this.requireEncryptionKey = required;
  }

  /**
   * Read-only completion check for key rotation: counts stored credential values that the PRIMARY
   * key alone cannot decrypt (still on a previous key, plaintext, or unreadable). Fallback keys are
   * deliberately not consulted. `reencryptStoredCredentials` only reports how many values it
   * rewrote and silently leaves a row behind when its compare-and-swap retries are exhausted, so
   * `APP_ENCRYPTION_KEY_PREVIOUS` may be removed only after every `notOnPrimaryKey` count is 0.
   */
  async verifyStoredCredentialEncryption(options?: {
    batchSize?: number;
    readOnly?: boolean;
    allowPreviousKeys?: boolean;
  }): Promise<{
    checked: number;
    notOnPrimaryKey: { oauthCredentials: number; totpSecrets: number; oauthApps: number };
  }> {
    if (options?.readOnly) {
      // Read-only check: no schema creation, migration or maintenance. An absent table means this
      // is not an initialised Voution database, which must not be reported as "nothing left".
      const present = await this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('oauth_credentials', 'users', 'platform_meta')"
        )
        .all<{ name: string }>();
      const names = new Set(present.results.map((row) => String(row.name)));
      const missing = ['oauth_credentials', 'users', 'platform_meta'].filter((name) => !names.has(name));
      if (missing.length > 0) {
        throw new Error(
          `Read-only credential check needs an initialised database; missing table(s): ${missing.join(', ')}.`
        );
      }
    } else {
      await this.ensureReady();
    }
    const primaryKey = (this.encryptionKey || '').trim();
    if (!primaryKey || primaryKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
      throw new Error(
        `APP_ENCRYPTION_KEY (at least ${MIN_ENCRYPTION_KEY_LENGTH} characters) is required to verify stored credentials.`
      );
    }
    const fallbackKeys = options?.allowPreviousKeys ? this.previousEncryptionKeys : [];
    const batchSize = Math.max(10, Math.min(200, options?.batchSize ?? 50));
    let checked = 0;
    const onPrimaryKey = async (stored: string | null | undefined): Promise<boolean> => {
      if (!stored) return true;
      checked += 1;
      if (!isEncryptedValue(stored)) return false;
      try {
        const res = await decryptAtRestWithStatus(stored, primaryKey, fallbackKeys);
        return options?.allowPreviousKeys ? true : res.usedPrimaryKey;
      } catch {
        return false;
      }
    };
    const notOnPrimaryKey = { oauthCredentials: 0, totpSecrets: 0, oauthApps: 0 };

    let lastCredBlogId = -1;
    let lastCredNetwork = '';
    while (true) {
      const creds = await this.db
        .prepare(
          `SELECT blog_id, network, access_token, refresh_token
           FROM oauth_credentials
           WHERE blog_id > ? OR (blog_id = ? AND network > ?)
           ORDER BY blog_id ASC, network ASC
           LIMIT ?`
        )
        .bind(lastCredBlogId, lastCredBlogId, lastCredNetwork, batchSize)
        .all<Record<string, unknown>>();
      if (creds.results.length === 0) break;
      for (const row of creds.results) {
        lastCredBlogId = Number(row.blog_id);
        lastCredNetwork = String(row.network);
        const accessOk = await onPrimaryKey(row.access_token ? String(row.access_token) : null);
        const refreshOk = await onPrimaryKey(row.refresh_token ? String(row.refresh_token) : null);
        if (!accessOk || !refreshOk) notOnPrimaryKey.oauthCredentials += 1;
      }
      if (creds.results.length < batchSize) break;
    }

    let lastUserId = 0;
    while (true) {
      const users = await this.db
        .prepare(
          `SELECT user_id, totp_secret
           FROM users
           WHERE user_id > ? AND totp_secret IS NOT NULL
           ORDER BY user_id ASC
           LIMIT ?`
        )
        .bind(lastUserId, batchSize)
        .all<{ user_id: number; totp_secret: string }>();
      if (users.results.length === 0) break;
      for (const u of users.results) {
        lastUserId = Number(u.user_id);
        if (!(await onPrimaryKey(u.totp_secret))) notOnPrimaryKey.totpSecrets += 1;
      }
      if (users.results.length < batchSize) break;
    }

    const metaRow = await this.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
      .first<{ value_json: string }>();
    if (metaRow?.value_json) {
      const parsed = JSON.parse(metaRow.value_json) as PlatformGlobalMeta;
      for (const provider of Object.keys(parsed.oauthAppConfig ?? {}) as OAuthAppProviderKey[]) {
        if (!(await onPrimaryKey(parsed.oauthAppConfig?.[provider]?.clientSecret))) {
          notOnPrimaryKey.oauthApps += 1;
        }
      }
      if (!(await onPrimaryKey(parsed.aiProviderConfig?.apiKey))) notOnPrimaryKey.oauthApps += 1;
    }

    return { checked, notOnPrimaryKey };
  }

  async reencryptStoredCredentials(
    newKey?: string,
    options?: { previousKey?: string; batchSize?: number }
  ): Promise<{
    oauthCredentialsUpdated: number;
    totpSecretsUpdated: number;
    oauthAppsUpdated: number;
  }> {
    await this.ensureReady();
    const targetKey = (newKey?.trim() || this.encryptionKey || '').trim();
    if (!targetKey || targetKey.length < MIN_ENCRYPTION_KEY_LENGTH) {
      throw new Error(
        `APP_ENCRYPTION_KEY (at least ${MIN_ENCRYPTION_KEY_LENGTH} characters) is required to encrypt or rotate stored credentials.`
      );
    }
    const candidateFallbacks = Array.from(
      new Set(
        [
          options?.previousKey,
          this.encryptionKey,
          ...this.previousEncryptionKeys
        ]
          .map((k) => k?.trim())
          .filter((k): k is string => Boolean(k) && k !== targetKey)
      )
    );
    const batchSize = Math.max(10, Math.min(200, options?.batchSize ?? 50));

    let oauthCredentialsUpdated = 0;
    let totpSecretsUpdated = 0;
    let oauthAppsUpdated = 0;

    // 1. Resumable paged rotation of oauth_credentials (skips rows already encrypted with targetKey)
    let lastCredBlogId = -1;
    let lastCredNetwork = '';
    while (true) {
      const creds = await this.db
        .prepare(
          `SELECT blog_id, network, access_token, refresh_token
           FROM oauth_credentials
           WHERE blog_id > ? OR (blog_id = ? AND network > ?)
           ORDER BY blog_id ASC, network ASC
           LIMIT ?`
        )
        .bind(lastCredBlogId, lastCredBlogId, lastCredNetwork, batchSize)
        .all<Record<string, unknown>>();
      if (creds.results.length === 0) break;

      for (const row of creds.results) {
        lastCredBlogId = Number(row.blog_id);
        lastCredNetwork = String(row.network);
        let curAccess = String(row.access_token || '');
        let curRefresh = row.refresh_token ? String(row.refresh_token) : null;

        for (let attempt = 0; attempt < 3; attempt += 1) {
          const accessDec = curAccess
            ? await decryptAtRestWithStatus(curAccess, targetKey, candidateFallbacks)
            : { plaintext: '', usedPrimaryKey: true };
          const refreshDec = curRefresh
            ? await decryptAtRestWithStatus(curRefresh, targetKey, candidateFallbacks)
            : { plaintext: '', usedPrimaryKey: true };

          const accessNeedsWrite = Boolean(curAccess) && (!isEncryptedValue(curAccess) || !accessDec.usedPrimaryKey);
          const refreshNeedsWrite = Boolean(curRefresh) && (!isEncryptedValue(curRefresh) || !refreshDec.usedPrimaryKey);
          if (!accessNeedsWrite && !refreshNeedsWrite) break;

          const encAccess = accessNeedsWrite
            ? await encryptAtRest(accessDec.plaintext, targetKey, { requireKey: true })
            : curAccess;
          const encRefresh = refreshNeedsWrite
            ? await encryptAtRest(refreshDec.plaintext, targetKey, { requireKey: true })
            : curRefresh;

          // Compare-and-swap against the exact ciphertext read so a concurrent token refresh is never clobbered
          const casRes = await this.db.batch([
            this.db
              .prepare(
                `UPDATE oauth_credentials
                 SET access_token = ?, refresh_token = ?
                 WHERE blog_id = ? AND network = ?
                   AND access_token = ?
                   AND ((refresh_token IS NULL AND ? IS NULL) OR refresh_token = ?)`
              )
              .bind(encAccess, encRefresh, lastCredBlogId, lastCredNetwork, curAccess, curRefresh, curRefresh),
            this.db
              .prepare('SELECT access_token, refresh_token FROM oauth_credentials WHERE blog_id = ? AND network = ?')
              .bind(lastCredBlogId, lastCredNetwork)
          ]);
          const postRow = (
            casRes[1] as { results?: Array<{ access_token?: string; refresh_token?: string | null }> } | undefined
          )?.results?.[0];
          if (!postRow) break; // Credential was deleted concurrently
          const latestAccess = String(postRow.access_token || '');
          const latestRefresh = postRow.refresh_token ? String(postRow.refresh_token) : null;
          if (latestAccess === encAccess && latestRefresh === encRefresh) {
            oauthCredentialsUpdated += 1;
            break;
          }
          // Concurrent update detected: reload the newer row values and retry rotation
          curAccess = latestAccess;
          curRefresh = latestRefresh;
        }
      }

      if (creds.results.length < batchSize) break;
    }

    // 2. Resumable paged rotation of users.totp_secret with compare-and-swap
    let lastUserId = 0;
    while (true) {
      const users = await this.db
        .prepare(
          `SELECT user_id, totp_secret
           FROM users
           WHERE user_id > ? AND totp_secret IS NOT NULL
           ORDER BY user_id ASC
           LIMIT ?`
        )
        .bind(lastUserId, batchSize)
        .all<{ user_id: number; totp_secret: string }>();
      if (users.results.length === 0) break;

      for (const u of users.results) {
        lastUserId = Number(u.user_id);
        let curTotp: string | null = u.totp_secret;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (!curTotp) break;
          const dec = await decryptAtRestWithStatus(curTotp, targetKey, candidateFallbacks);
          if (isEncryptedValue(curTotp) && dec.usedPrimaryKey) break;
          const enc = await encryptAtRest(dec.plaintext, targetKey, { requireKey: true });
          const casRes = await this.db.batch([
            this.db
              .prepare('UPDATE users SET totp_secret = ? WHERE user_id = ? AND totp_secret = ?')
              .bind(enc, lastUserId, curTotp),
            this.db.prepare('SELECT totp_secret FROM users WHERE user_id = ?').bind(lastUserId)
          ]);
          const postRow = (casRes[1] as { results?: Array<{ totp_secret?: string | null }> } | undefined)?.results?.[0];
          if (!postRow || !postRow.totp_secret) break;
          const latestTotp = String(postRow.totp_secret);
          if (latestTotp === enc) {
            totpSecretsUpdated += 1;
            break;
          }
          curTotp = latestTotp;
        }
      }

      if (users.results.length < batchSize) break;
    }

    // 3. Resumable rotation of platform_meta.oauthAppConfig with compare-and-swap
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const metaRow = await this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>();
      if (!metaRow?.value_json) break;

      const originalJson = metaRow.value_json;
      const parsed = JSON.parse(originalJson) as PlatformGlobalMeta;
      if (!parsed.oauthAppConfig && !parsed.aiProviderConfig?.apiKey) break;

      let dirty = false;
      let rotatedCount = 0;
      if (parsed.oauthAppConfig) {
        for (const provider of Object.keys(parsed.oauthAppConfig) as OAuthAppProviderKey[]) {
          const pair = parsed.oauthAppConfig[provider];
          if (!pair?.clientSecret) continue;
          const dec = await decryptAtRestWithStatus(pair.clientSecret, targetKey, candidateFallbacks);
          if (isEncryptedValue(pair.clientSecret) && dec.usedPrimaryKey) continue;
          pair.clientSecret = await encryptAtRest(dec.plaintext, targetKey, { requireKey: true });
          rotatedCount += 1;
          dirty = true;
        }
      }
      if (parsed.aiProviderConfig?.apiKey) {
        const dec = await decryptAtRestWithStatus(
          parsed.aiProviderConfig.apiKey,
          targetKey,
          candidateFallbacks
        );
        if (!(isEncryptedValue(parsed.aiProviderConfig.apiKey) && dec.usedPrimaryKey)) {
          parsed.aiProviderConfig.apiKey = await encryptAtRest(dec.plaintext, targetKey, {
            requireKey: true
          });
          rotatedCount += 1;
          dirty = true;
        }
      }
      if (!dirty) break;

      const nextJson = JSON.stringify(parsed);
      const casRes = await this.db.batch([
        this.db
          .prepare("UPDATE platform_meta SET value_json = ? WHERE key = 'global' AND value_json = ?")
          .bind(nextJson, originalJson),
        this.db.prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
      ]);
      const postMeta = (casRes[1] as { results?: Array<{ value_json?: string }> } | undefined)?.results?.[0];
      if (postMeta?.value_json === nextJson) {
        oauthAppsUpdated += rotatedCount;
        break;
      }
      // Concurrent global metadata edit occurred: loop to reload fresh metadata and merge cleanly
    }

    // Switch active encryption key while keeping fallback keys available until operator removes them
    if (this.encryptionKey && this.encryptionKey !== targetKey && !this.previousEncryptionKeys.includes(this.encryptionKey)) {
      this.previousEncryptionKeys.unshift(this.encryptionKey);
    }
    for (const k of candidateFallbacks) {
      if (!this.previousEncryptionKeys.includes(k)) {
        this.previousEncryptionKeys.push(k);
      }
    }
    this.encryptionKey = targetKey;
    return { oauthCredentialsUpdated, totpSecretsUpdated, oauthAppsUpdated };
  }

  private async loadBackfillCheckpoint(): Promise<BackfillCheckpoint> {
    const marker = await this.db
      .prepare('SELECT value_json FROM platform_meta WHERE key = ?')
      .bind(BACKFILL_META_KEY)
      .first<{ value_json: string }>();
    if (!marker?.value_json) {
      return defaultBackfillCheckpoint();
    }
    try {
      const parsed = JSON.parse(marker.value_json) as Partial<BackfillCheckpoint> & {
        lastUserId?: number;
        lastEventId?: string;
      };
      return {
        indexLastUserId: Number(parsed.indexLastUserId ?? parsed.lastUserId ?? 0),
        indexCompleted: Boolean(parsed.indexCompleted),
        invoicesMigrated: Boolean(parsed.invoicesMigrated),
        scrubLastEventId: String(parsed.scrubLastEventId ?? parsed.lastEventId ?? ''),
        scrubEventsCompleted: Boolean(parsed.scrubEventsCompleted),
        scrubLastUserId: Number(parsed.scrubLastUserId ?? 0),
        scrubWorkspacesCompleted: Boolean(parsed.scrubWorkspacesCompleted),
        completed: Boolean(parsed.completed),
        completedAt: parsed.completedAt
      };
    } catch {
      return defaultBackfillCheckpoint();
    }
  }

  private async saveBackfillCheckpoint(cp: BackfillCheckpoint): Promise<void> {
    await this.db
      .prepare('INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES (?, ?)')
      .bind(BACKFILL_META_KEY, JSON.stringify(cp))
      .run();
  }

  private async finalizeCheckpointCompletion(cp: BackfillCheckpoint, pendingRemaining: number): Promise<boolean> {
    const allDone =
      cp.indexCompleted &&
      cp.invoicesMigrated &&
      cp.scrubEventsCompleted &&
      cp.scrubWorkspacesCompleted &&
      pendingRemaining === 0;
    cp.completed = allDone;
    if (allDone && !cp.completedAt) {
      cp.completedAt = new Date().toISOString();
    } else if (!allDone) {
      cp.completedAt = undefined;
    }
    await this.saveBackfillCheckpoint(cp);
    return allDone;
  }

  async ensureReady(): Promise<void> {
    const existing = READY_PROMISES.get(this.db);
    if (existing) {
      await existing;
      return;
    }
    const initPromise = (async () => {
      const tableListSql = REQUIRED_SCHEMA_TABLES.map((name) => `'${name}'`).join(', ');
      const indexListSql = HARDENING_INDEX_NAMES.map((name) => `'${name}'`).join(', ');
      const schemaCheck = await this.db
        .prepare(
          `SELECT COUNT(*) AS cnt,
           (SELECT pk FROM pragma_table_info('scheduled_posts') WHERE name = 'user_id') AS scope_pk,
           (SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN (${indexListSql})) AS idx_cnt
           FROM sqlite_master WHERE type = 'table' AND name IN (${tableListSql})`
        )
        .first<{ cnt: number; scope_pk: number | null; idx_cnt: number }>();
      if (Number(schemaCheck?.cnt ?? 0) < REQUIRED_SCHEMA_TABLES.length) {
        await this.db.batch(SCHEMA_STATEMENTS.map((sql) => this.db.prepare(sql)));
      } else if (Number(schemaCheck?.idx_cnt ?? 0) < HARDENING_INDEX_NAMES.length) {
        // Idempotently apply newer hot-path indexes to pre-existing SQLite/D1 databases.
        await this.db.batch(HARDENING_INDEX_STATEMENTS.map((sql) => this.db.prepare(sql)));
      }
      // Existing local installations bootstrap from code rather than Wrangler.
      if (schemaCheck?.scope_pk === 0) {
        await this.db.batch([
          `CREATE TABLE scheduled_posts_scoped (
    post_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    scheduled_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'SCHEDULED',
    claimed_at TEXT,
    claim_token TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, post_id)
  )`,
          `INSERT INTO scheduled_posts_scoped SELECT * FROM scheduled_posts`,
          `DROP TABLE scheduled_posts`,
          `ALTER TABLE scheduled_posts_scoped RENAME TO scheduled_posts`,
          `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_due ON scheduled_posts(status, scheduled_at)`,
          `CREATE INDEX IF NOT EXISTS idx_scheduled_posts_user ON scheduled_posts(user_id, status)`,
          `CREATE TABLE autolist_schedules_scoped (
    autolist_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    blog_id INTEGER NOT NULL,
    next_run_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, autolist_id)
  )`,
          `INSERT INTO autolist_schedules_scoped SELECT * FROM autolist_schedules`,
          `DROP TABLE autolist_schedules`,
          `ALTER TABLE autolist_schedules_scoped RENAME TO autolist_schedules`,
          `CREATE INDEX IF NOT EXISTS idx_autolist_schedules_due ON autolist_schedules(active, next_run_at)`,
        ].map(sql => this.db.prepare(sql)));
      }
      const cp = await this.loadBackfillCheckpoint();
      if (!cp.completed) {
        // Keep cold request initialization strictly within D1 Free 50-query budgets even when
        // every legacy workspace has historical attribution URLs needing cleanup.
        await this.runMaintenanceStepInternal({
          userBatchSize: INLINE_INIT_USER_LIMIT,
          eventBatchSize: INLINE_INIT_EVENT_LIMIT,
          maxPages: 1,
          maxWorkspaceMutations: INLINE_INIT_MAX_WORKSPACE_MUTATIONS,
          drainLimit: INLINE_INIT_DRAIN_LIMIT,
          checkpoint: cp
        });
      }
    })();
    READY_PROMISES.set(this.db, initPromise);
    try {
      await initPromise;
    } catch (err) {
      READY_PROMISES.delete(this.db);
      throw err;
    }
  }

  private async hydrateUserChunks(
    user: UserAccountRow,
    options?: UserHydrationOptions
  ): Promise<UserAccountRow> {
    const wsAny = user.workspace as unknown as Record<string, unknown>;
    const hasChunkFlag = Boolean(wsAny._chunkedCollections);
    delete wsAny._chunkedCollections;

    const requested = resolveRequestedCollections(options);
    if (requested.size === 0) {
      if (hasChunkFlag) {
        if (!Array.isArray(user.workspace.plannerPosts)) user.workspace.plannerPosts = [];
        if (!Array.isArray(user.workspace.deletedPosts)) user.workspace.deletedPosts = [];
        if (!Array.isArray(user.workspace.inboxThreads)) user.workspace.inboxThreads = [];
        HYDRATED_CHUNK_STATE.set(user, {
          wasChunked: true,
          hydratedCollections: new Set(),
          collections: { plannerPosts: [], deletedPosts: [], inboxThreads: [] },
          threadMessages: undefined
        });
      } else {
        HYDRATED_CHUNK_STATE.set(user, {
          wasChunked: false,
          hydratedCollections: new Set(['plannerPosts', 'deletedPosts', 'inboxThreads', 'threadMessages']),
          collections: { plannerPosts: [], deletedPosts: [], inboxThreads: [] },
          threadMessages: undefined
        });
      }
      return user;
    }

    const collectionTargets = (['plannerPosts', 'deletedPosts', 'inboxThreads'] as const).filter((col) =>
      requested.has(col)
    );
    const byCollection = new Map<string, unknown[]>();
    const rawCollectionChunks: HydratedChunkState['collections'] = {
      plannerPosts: [],
      deletedPosts: [],
      inboxThreads: []
    };
    let lastCollection = '';
    let lastChunkIndex = -1;
    let totalCollectionChunks = 0;

    if (collectionTargets.length > 0) {
      const colFilterSql =
        collectionTargets.length === 3
          ? ''
          : `AND collection IN (${collectionTargets.map((c) => `'${c}'`).join(', ')})`;

      // Fetch requested collection chunks in bounded pages to avoid hitting D1's 50 MB single-result limit
      while (true) {
        const page = await this.db
          .prepare(
            `SELECT collection, chunk_index, payload_json
             FROM user_collection_chunks
             WHERE user_id = ?
               ${colFilterSql}
               AND (collection > ? OR (collection = ? AND chunk_index > ?))
             ORDER BY collection ASC, chunk_index ASC
             LIMIT ?`
          )
          .bind(user.userId, lastCollection, lastCollection, lastChunkIndex, HYDRATE_CHUNK_PAGE_SIZE)
          .all<{ collection: string; chunk_index: number; payload_json: string }>();

        if (page.results.length === 0) break;
        totalCollectionChunks += page.results.length;

        for (const row of page.results) {
          lastCollection = String(row.collection);
          lastChunkIndex = Number(row.chunk_index);
          const rawJson = String(row.payload_json);
          if (
            lastCollection === 'plannerPosts' ||
            lastCollection === 'deletedPosts' ||
            lastCollection === 'inboxThreads'
          ) {
            rawCollectionChunks[lastCollection].push(rawJson);
          }
          try {
            const arr = JSON.parse(rawJson);
            if (Array.isArray(arr)) {
              const existing = byCollection.get(lastCollection) ?? [];
              existing.push(...arr);
              byCollection.set(lastCollection, existing);
            }
          } catch {
            // Ignore malformed chunk
          }
        }

        if (page.results.length < HYDRATE_CHUNK_PAGE_SIZE) break;
      }
    }

    if (totalCollectionChunks === 0 && !hasChunkFlag) {
      HYDRATED_CHUNK_STATE.set(user, {
        wasChunked: false,
        hydratedCollections: requested,
        collections: rawCollectionChunks,
        threadMessages: undefined
      });
      return user;
    }

    if (requested.has('plannerPosts')) {
      if (byCollection.has('plannerPosts')) {
        user.workspace.plannerPosts = byCollection.get('plannerPosts') as UserAccountRow['workspace']['plannerPosts'];
      } else if (hasChunkFlag && !Array.isArray(user.workspace.plannerPosts)) {
        user.workspace.plannerPosts = [];
      }
    }

    if (requested.has('deletedPosts')) {
      if (byCollection.has('deletedPosts')) {
        user.workspace.deletedPosts = byCollection.get('deletedPosts') as UserAccountRow['workspace']['deletedPosts'];
      } else if (hasChunkFlag && !Array.isArray(user.workspace.deletedPosts)) {
        user.workspace.deletedPosts = [];
      }
    }

    if (requested.has('inboxThreads')) {
      if (byCollection.has('inboxThreads')) {
        user.workspace.inboxThreads = byCollection.get('inboxThreads') as UserAccountRow['workspace']['inboxThreads'];
      } else if (hasChunkFlag && !Array.isArray(user.workspace.inboxThreads)) {
        user.workspace.inboxThreads = [];
      }
    }

    // Rehydrate ordered thread message pages without truncation ONLY when requested
    let rawThreadChunks: Map<string, string[]> | undefined;
    if (requested.has('threadMessages')) {
      rawThreadChunks = new Map<string, string[]>();
      const needsThreadMessages = (user.workspace.inboxThreads ?? []).some((t) =>
        Boolean((t as unknown as { _messagesChunked?: boolean })._messagesChunked)
      );
      if (needsThreadMessages) {
        const messagesByThread = new Map<string, InboxMessage[]>();
        let lastThreadId = '';
        let lastMsgChunk = -1;
        while (true) {
          const msgPage = await this.db
            .prepare(
              `SELECT thread_id, chunk_index, payload_json
               FROM user_thread_message_chunks
               WHERE user_id = ?
                 AND (thread_id > ? OR (thread_id = ? AND chunk_index > ?))
               ORDER BY thread_id ASC, chunk_index ASC
               LIMIT ?`
            )
            .bind(user.userId, lastThreadId, lastThreadId, lastMsgChunk, HYDRATE_CHUNK_PAGE_SIZE)
            .all<{ thread_id: string; chunk_index: number; payload_json: string }>();

          if (msgPage.results.length === 0) break;

          for (const row of msgPage.results) {
            lastThreadId = String(row.thread_id);
            lastMsgChunk = Number(row.chunk_index);
            const rawJson = String(row.payload_json);
            const rawList = rawThreadChunks.get(lastThreadId) ?? [];
            rawList.push(rawJson);
            rawThreadChunks.set(lastThreadId, rawList);
            try {
              const arr = JSON.parse(rawJson);
              if (Array.isArray(arr)) {
                const list = messagesByThread.get(lastThreadId) ?? [];
                list.push(...(arr as InboxMessage[]));
                messagesByThread.set(lastThreadId, list);
              }
            } catch {
              // Ignore malformed message page
            }
          }

          if (msgPage.results.length < HYDRATE_CHUNK_PAGE_SIZE) break;
        }

        for (const thread of user.workspace.inboxThreads ?? []) {
          const raw = thread as unknown as { _messagesChunked?: boolean };
          if (raw._messagesChunked) {
            thread.messages = messagesByThread.get(thread.id) ?? [];
            delete raw._messagesChunked;
          }
        }
      }
    }

    HYDRATED_CHUNK_STATE.set(user, {
      wasChunked: true,
      hydratedCollections: requested,
      collections: rawCollectionChunks,
      threadMessages: rawThreadChunks
    });
    return user;
  }

  private async patchWorkspaceJsonAtomic(
    userId: number,
    patcher: (workspace: UserAccountRow['workspace']) => boolean
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const row = await this.db
        .prepare(
          `SELECT u.workspace_json, COALESCE(r.version, 0) AS row_version
           FROM users u
           LEFT JOIN user_revisions r ON r.user_id = u.user_id
           WHERE u.user_id = ?`
        )
        .bind(userId)
        .first<{ workspace_json: string; row_version: number }>();
      if (!row?.workspace_json) return false;

      let ws: UserAccountRow['workspace'];
      try {
        ws = JSON.parse(String(row.workspace_json)) as UserAccountRow['workspace'];
      } catch {
        return false;
      }
      if (!patcher(ws)) return false;

      const expectedVersion = Number(row.row_version ?? 0);
      const nextVersion = expectedVersion + 1;
      const writeToken = randomToken('mrev', 12);
      const now = new Date().toISOString();
      const nextJson = JSON.stringify(ws);

      const revStmt =
        expectedVersion === 0
          ? this.db
              .prepare(
                `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
                 VALUES (?, 1, ?, ?)`
              )
              .bind(userId, writeToken, now)
          : this.db
              .prepare(
                `UPDATE user_revisions
                 SET version = ?, write_token = ?, updated_at = ?
                 WHERE user_id = ? AND version = ?`
              )
              .bind(nextVersion, writeToken, now, userId, expectedVersion);

      const res = await this.db.batch([
        revStmt,
        this.db
          .prepare(
            `UPDATE users
             SET workspace_json = ?, updated_at = ?
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(nextJson, now, userId, userId, writeToken),
        this.db
          .prepare('SELECT write_token FROM user_revisions WHERE user_id = ?')
          .bind(userId)
      ]);
      const verify = (res[2] as { results?: Array<{ write_token?: string }> } | undefined)?.results?.[0];
      if (verify?.write_token === writeToken) {
        return true;
      }
    }
    return false;
  }

  private async batchPatchWorkspaceJsonAtomic(
    items: Array<{
      userId: number;
      expectedVersion: number;
      nextWorkspaceJson: string;
      retryPatcher: (workspace: UserAccountRow['workspace']) => boolean;
    }>
  ): Promise<number> {
    if (items.length === 0) return 0;
    let updatedCount = 0;
    const now = new Date().toISOString();
    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
    const tokens: string[] = [];

    for (const item of items) {
      const writeToken = randomToken('mrev', 12);
      tokens.push(writeToken);
      const nextVersion = item.expectedVersion + 1;
      const revStmt =
        item.expectedVersion === 0
          ? this.db
              .prepare(
                `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
                 VALUES (?, 1, ?, ?)`
              )
              .bind(item.userId, writeToken, now)
          : this.db
              .prepare(
                `UPDATE user_revisions
                 SET version = ?, write_token = ?, updated_at = ?
                 WHERE user_id = ? AND version = ?`
              )
              .bind(nextVersion, writeToken, now, item.userId, item.expectedVersion);

      stmts.push(
        revStmt,
        this.db
          .prepare(
            `UPDATE users
             SET workspace_json = ?, updated_at = ?
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(item.nextWorkspaceJson, now, item.userId, item.userId, writeToken),
        this.db
          .prepare('SELECT write_token FROM user_revisions WHERE user_id = ?')
          .bind(item.userId)
      );
    }

    const batchResults = await this.db.batch(stmts);
    const conflicts: typeof items = [];
    for (let i = 0; i < items.length; i += 1) {
      const verifyRes = batchResults[i * 3 + 2] as
        | { results?: Array<{ write_token?: string }> }
        | undefined;
      if (verifyRes?.results?.[0]?.write_token === tokens[i]) {
        updatedCount += 1;
      } else {
        conflicts.push(items[i]);
      }
    }

    for (const conflict of conflicts) {
      if (await this.patchWorkspaceJsonAtomic(conflict.userId, conflict.retryPatcher)) {
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  private async runBackfillDerivedIndexesInternal(options?: {
    batchSize?: number;
    maxPages?: number;
    resetCursor?: boolean;
    maxWorkspaceMutations?: number;
    checkpoint?: BackfillCheckpoint;
    deferCheckpointSave?: boolean;
  }): Promise<{
    scheduledPosts: number;
    autolists: number;
    memberships: number;
    invoices: number;
    planExpiries: number;
    workspaceMutations: number;
    completed: boolean;
  }> {
    const nowIso = new Date().toISOString();
    const batchSize = Math.max(1, Math.min(50, options?.batchSize ?? 25));
    const maxPages = options?.maxPages ?? Number.POSITIVE_INFINITY;
    const maxWorkspaceMutations = options?.maxWorkspaceMutations ?? Number.POSITIVE_INFINITY;
    const cp = options?.checkpoint ?? (await this.loadBackfillCheckpoint());
    if (options?.resetCursor) {
      cp.indexLastUserId = 0;
      cp.indexCompleted = false;
      cp.invoicesMigrated = false;
      cp.completed = false;
      cp.completedAt = undefined;
    }

    let scheduledPosts = 0;
    let autolists = 0;
    let memberships = 0;
    let invoices = 0;
    let planExpiries = 0;
    let workspaceMutations = 0;
    let pagesRun = 0;
    let checkpointDirty = Boolean(options?.resetCursor);

    while (!cp.indexCompleted && pagesRun < maxPages) {
      const usersRes = await this.db
        .prepare(
          `SELECT u.user_id, u.email, u.plan, u.status, u.role, u.workspace_json, u.created_at,
                  COALESCE(r.version, 0) AS row_version
           FROM users u
           LEFT JOIN user_revisions r ON r.user_id = u.user_id
           WHERE u.user_id > ?
           ORDER BY u.user_id ASC
           LIMIT ?`
        )
        .bind(cp.indexLastUserId, batchSize)
        .all<Record<string, unknown>>();

      if (usersRes.results.length === 0) {
        cp.indexCompleted = true;
        checkpointDirty = true;
        break;
      }

      const pageUserIds = usersRes.results.map((r) => Number(r.user_id));

      // Bulk-load chunked plannerPosts in chunks <= 80 bound params (D1 allows max 100 params/statement)
      const chunkedPostsByUser = new Map<number, UserAccountRow['workspace']['plannerPosts']>();
      for (const idChunk of chunkArray(pageUserIds, MAX_SQL_IN_PARAMS)) {
        const ph = idChunk.map(() => '?').join(', ');
        const postChunksRes = await this.db
          .prepare(
            `SELECT user_id, payload_json
             FROM user_collection_chunks
             WHERE collection = 'plannerPosts' AND user_id IN (${ph})
             ORDER BY user_id ASC, chunk_index ASC`
          )
          .bind(...idChunk)
          .all<{ user_id: number; payload_json: string }>();

        for (const ch of postChunksRes.results) {
          const uid = Number(ch.user_id);
          try {
            const arr = JSON.parse(String(ch.payload_json));
            if (Array.isArray(arr)) {
              const list = chunkedPostsByUser.get(uid) ?? [];
              list.push(...arr);
              chunkedPostsByUser.set(uid, list);
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }

      // Bulk-load existing brand_memberships in chunks <= 80 bound params
      const grantsByOwner = new Map<number, Array<{ user_id: number; blog_id: number }>>();
      for (const idChunk of chunkArray(pageUserIds, MAX_SQL_IN_PARAMS)) {
        const ph = idChunk.map(() => '?').join(', ');
        const grantsRes = await this.db
          .prepare(
            `SELECT owner_user_id, user_id, blog_id
             FROM brand_memberships
             WHERE owner_user_id IN (${ph})`
          )
          .bind(...idChunk)
          .all<{ owner_user_id: number; user_id: number; blog_id: number }>();

        for (const g of grantsRes.results) {
          const oid = Number(g.owner_user_id);
          const list = grantsByOwner.get(oid) ?? [];
          list.push({ user_id: Number(g.user_id), blog_id: Number(g.blog_id) });
          grantsByOwner.set(oid, list);
        }
      }

      // Parse workspaces once (keeping raw workspace structure intact without inlining chunked posts)
      const parsedUsers: Array<{
        userId: number;
        rowVersion: number;
        role: string;
        plan: string;
        status: string;
        workspace: UserAccountRow['workspace'];
        effectivePlannerPosts: UserAccountRow['workspace']['plannerPosts'];
      }> = [];
      const missingCollabEmails = new Set<string>();

      for (const row of usersRes.results) {
        const userId = Number(row.user_id);
        let workspace: UserAccountRow['workspace'];
        try {
          workspace = JSON.parse(String(row.workspace_json || '{}')) as UserAccountRow['workspace'];
        } catch {
          continue;
        }
        const chunkedPosts = chunkedPostsByUser.get(userId);
        const effectivePlannerPosts =
          chunkedPosts && chunkedPosts.length > 0
            ? chunkedPosts
            : Array.isArray(workspace.plannerPosts)
              ? workspace.plannerPosts
              : [];
        for (const member of Array.isArray(workspace.teamMembers) ? workspace.teamMembers : []) {
          if (
            member.status === 'ACTIVE' &&
            member.role !== 'OWNER' &&
            !(typeof member.collaboratorUserId === 'number' && Number.isFinite(member.collaboratorUserId)) &&
            member.email
          ) {
            missingCollabEmails.add(String(member.email).trim().toLowerCase());
          }
        }
        parsedUsers.push({
          userId,
          rowVersion: Number(row.row_version ?? 0),
          role: String(row.role || 'USER'),
          plan: String(row.plan || 'FREE'),
          status: String(row.status || 'ACTIVE'),
          workspace,
          effectivePlannerPosts
        });
      }

      // Split roster email lookups into <= 80 bound parameters per query (D1 100-param limit)
      const emailToUserId = new Map<string, number>();
      if (missingCollabEmails.size > 0) {
        const emailList = Array.from(missingCollabEmails);
        for (const emailChunk of chunkArray(emailList, MAX_SQL_IN_PARAMS)) {
          const emailPh = emailChunk.map(() => '?').join(', ');
          const lookupRes = await this.db
            .prepare(`SELECT user_id, email FROM users WHERE email IN (${emailPh})`)
            .bind(...emailChunk)
            .all<{ user_id: number; email: string }>();
          for (const row of lookupRes.results) {
            emailToUserId.set(String(row.email).trim().toLowerCase(), Number(row.user_id));
          }
        }
      }

      const scheduledPostRows: Array<[string, number, number, string, string]> = [];
      const deleteScheduledPostIds: Array<[number, string]> = [];
      const autolistRows: Array<[string, number, number, string, string]> = [];
      const planExpiryRows: Array<[number, string]> = [];
      const membershipRows: Array<[number, number, number, string, string]> = [];
      const staleGrantDeletes: Array<[number, number, number]> = [];
      const rosterPatchBatch: Array<{
        userId: number;
        expectedVersion: number;
        nextWorkspaceJson: string;
        retryPatcher: (ws: UserAccountRow['workspace']) => boolean;
      }> = [];

      let pageMaxUserId = cp.indexLastUserId;
      let stoppedEarly = false;

      for (const item of parsedUsers) {
        const { userId, rowVersion, role, plan, status, workspace, effectivePlannerPosts } = item;

        const brands = Array.isArray(workspace.brands) ? workspace.brands : [];
        const brandTzMap = new Map<number, string>();
        const activeBrandIds = new Set<number>();
        for (const b of brands) {
          brandTzMap.set(b.blogId, b.timezone || 'UTC');
          if (!b.deleted) activeBrandIds.add(b.blogId);
        }

        // Pre-compute roster patches to respect per-invocation workspace mutation budget
        const teamMembers = Array.isArray(workspace.teamMembers) ? workspace.teamMembers : [];
        const rosterIdPatches = new Map<string, number>();
        for (const member of teamMembers) {
          if (member.status !== 'ACTIVE' || member.role === 'OWNER') continue;
          const hasId =
            typeof member.collaboratorUserId === 'number' && Number.isFinite(member.collaboratorUserId);
          if (!hasId && member.email) {
            const resolvedId = emailToUserId.get(String(member.email).trim().toLowerCase());
            if (resolvedId) {
              rosterIdPatches.set(member.id, resolvedId);
            }
          }
        }

        if (
          rosterIdPatches.size > 0 &&
          workspaceMutations + rosterPatchBatch.length >= maxWorkspaceMutations
        ) {
          stoppedEarly = true;
          break;
        }

        pageMaxUserId = Math.max(pageMaxUserId, userId);

        // 1. Backfill scheduled_posts ONLY for active (non-deleted) brands without touching active PUBLISHING rows
        for (const post of effectivePlannerPosts) {
          if (post.status !== 'SCHEDULED') continue;
          if (!activeBrandIds.has(post.blogId)) {
            deleteScheduledPostIds.push([userId, post.id]);
            continue;
          }
          const normalizedIso =
            zonedLocalToUtcIso(post.scheduledAt, brandTzMap.get(post.blogId) || 'UTC') ||
            post.scheduledAt;
          scheduledPostRows.push([post.id, userId, post.blogId, normalizedIso, nowIso]);
          scheduledPosts += 1;
        }

        // 2. Backfill autolist_schedules ONLY for active brands
        const userAutoLists = Array.isArray(workspace.autolists) ? workspace.autolists : [];
        for (const al of userAutoLists) {
          if (!al.active || (al.entries?.length ?? 0) === 0 || !al.nextRunAt || !activeBrandIds.has(al.blogId)) {
            continue;
          }
          autolistRows.push([al.id, userId, al.blogId, al.nextRunAt, nowIso]);
          autolists += 1;
        }

        // 3. Backfill user_plan_expiries
        if (role !== 'ADMIN' && plan !== 'FREE' && status === 'ACTIVE') {
          const expiresAt =
            workspace.user?.trialActive && workspace.user?.trialEndsAt
              ? workspace.user.trialEndsAt
              : workspace.user?.validUntil || '2099-12-31T23:59:59.000Z';
          planExpiryRows.push([userId, expiresAt]);
          planExpiries += 1;
        }

        // 4. Backfill brand_memberships, persist resolved collaboratorUserId onto legacy roster entries,
        //    and reconcile/prune stale grants that no longer have an active roster member
        const authoritativeGrants = new Set<string>();
        for (const member of teamMembers) {
          if (member.status !== 'ACTIVE' || member.role === 'OWNER') continue;
          let collabUserId =
            typeof member.collaboratorUserId === 'number' && Number.isFinite(member.collaboratorUserId)
              ? member.collaboratorUserId
              : rosterIdPatches.get(member.id);
          if (!collabUserId || collabUserId === userId) continue;

          const assigned = Array.isArray(member.assignedBrands) ? member.assignedBrands : [];
          for (const blogId of assigned) {
            if (!activeBrandIds.has(blogId)) continue;
            authoritativeGrants.add(`${collabUserId}:${blogId}`);
            membershipRows.push([collabUserId, userId, blogId, member.role, nowIso]);
            memberships += 1;
          }
        }

        for (const g of grantsByOwner.get(userId) ?? []) {
          const key = `${g.user_id}:${g.blog_id}`;
          if (!authoritativeGrants.has(key)) {
            staleGrantDeletes.push([userId, g.user_id, g.blog_id]);
          }
        }

        if (rosterIdPatches.size > 0) {
          for (const m of workspace.teamMembers ?? []) {
            const patchedId = rosterIdPatches.get(m.id);
            if (patchedId && m.collaboratorUserId !== patchedId) {
              m.collaboratorUserId = patchedId;
            }
          }
          rosterPatchBatch.push({
            userId,
            expectedVersion: rowVersion,
            nextWorkspaceJson: JSON.stringify(workspace),
            retryPatcher: (ws) => {
              let mutated = false;
              for (const m of ws.teamMembers ?? []) {
                const patchedId = rosterIdPatches.get(m.id);
                if (patchedId && m.collaboratorUserId !== patchedId) {
                  m.collaboratorUserId = patchedId;
                  mutated = true;
                }
              }
              return mutated;
            }
          });
        }
      }

      // Build compact multi-row SQL statements (each strictly <= 80 bound parameters)
      const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
      for (const delChunk of chunkArray(deleteScheduledPostIds, 40)) {
        const ph = delChunk.map(() => '(?, ?)' ).join(', ');
        stmts.push(
          this.db
            .prepare(`DELETE FROM scheduled_posts WHERE status != 'PUBLISHING' AND (user_id, post_id) IN (${ph})`)
            .bind(...delChunk.flat())
        );
      }
      for (const spChunk of chunkArray(scheduledPostRows, 16)) {
        const valuesSql = spChunk.map(() => "(?, ?, ?, ?, 'SCHEDULED', NULL, NULL, ?)").join(', ');
        const binds: unknown[] = [];
        for (const row of spChunk) binds.push(...row);
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO scheduled_posts (
                 post_id, user_id, blog_id, scheduled_at, status, claimed_at, claim_token, updated_at
               ) VALUES ${valuesSql}`
            )
            .bind(...binds)
        );
      }
      for (const alChunk of chunkArray(autolistRows, 16)) {
        const valuesSql = alChunk.map(() => '(?, ?, ?, ?, 1, ?)').join(', ');
        const binds: unknown[] = [];
        for (const row of alChunk) binds.push(...row);
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO autolist_schedules (
                 autolist_id, user_id, blog_id, next_run_at, active, updated_at
               ) VALUES ${valuesSql}`
            )
            .bind(...binds)
        );
      }
      for (const expChunk of chunkArray(planExpiryRows, 40)) {
        const valuesSql = expChunk.map(() => '(?, ?)').join(', ');
        const binds: unknown[] = [];
        for (const row of expChunk) binds.push(...row);
        stmts.push(
          this.db
            .prepare(`INSERT OR IGNORE INTO user_plan_expiries (user_id, expires_at) VALUES ${valuesSql}`)
            .bind(...binds)
        );
      }
      for (const memChunk of chunkArray(membershipRows, 16)) {
        const valuesSql = memChunk.map(() => '(?, ?, ?, ?, ?)').join(', ');
        const binds: unknown[] = [];
        for (const row of memChunk) binds.push(...row);
        stmts.push(
          this.db
            .prepare(
              `INSERT OR IGNORE INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
               VALUES ${valuesSql}`
            )
            .bind(...binds)
        );
      }
      for (const [oid, uid, bid] of staleGrantDeletes) {
        stmts.push(
          this.db
            .prepare('DELETE FROM brand_memberships WHERE owner_user_id = ? AND user_id = ? AND blog_id = ?')
            .bind(oid, uid, bid)
        );
      }

      if (stmts.length > 0) {
        for (let i = 0; i < stmts.length; i += 25) {
          await this.db.batch(stmts.slice(i, i + 25));
        }
      }

      if (rosterPatchBatch.length > 0) {
        workspaceMutations += await this.batchPatchWorkspaceJsonAtomic(rosterPatchBatch);
      }

      cp.indexLastUserId = pageMaxUserId;
      checkpointDirty = true;
      pagesRun += 1;
      if (stoppedEarly) {
        break;
      }
      if (usersRes.results.length < batchSize) {
        cp.indexCompleted = true;
        break;
      }
    }

    // 5. One-time migration of legacy platform_meta.invoices into normalized invoices table
    if (!cp.invoicesMigrated) {
      const metaRow = await this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>();
      const invRows: Array<[string, string | null, number | null, string, string, string, number, string, string]> = [];
      let clearLegacyArray = false;
      let parsedMeta: Partial<PlatformGlobalMeta> | null = null;
      if (metaRow?.value_json) {
        try {
          parsedMeta = JSON.parse(metaRow.value_json) as Partial<PlatformGlobalMeta>;
          if (Array.isArray(parsedMeta.invoices) && parsedMeta.invoices.length > 0) {
            clearLegacyArray = true;
            for (const inv of parsedMeta.invoices) {
              if (!inv?.id) continue;
              const inferredOrderId =
                inv.orderId ?? (inv.id.startsWith('INV-') ? inv.id.slice(4) : null);
              invRows.push([
                inv.id,
                inferredOrderId,
                inv.userId ?? null,
                inv.date || nowIso.slice(0, 10),
                inv.customerEmail || '',
                inv.plan || 'STARTER',
                Number(inv.amountUsd || 0),
                inv.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
                inv.createdAt || (inv.date ? `${inv.date}T00:00:00.000Z` : nowIso)
              ]);
              invoices += 1;
            }
          }
        } catch {
          // Ignore malformed meta JSON
        }
      }
      const invStmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
      for (const invChunk of chunkArray(invRows, 8)) {
        const valuesSql = invChunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const binds: unknown[] = [];
        for (const row of invChunk) binds.push(...row);
        invStmts.push(
          this.db
            .prepare(
              `INSERT INTO invoices (
                 id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
               ) VALUES ${valuesSql}
               ON CONFLICT DO NOTHING`
            )
            .bind(...binds)
        );
      }
      for (let i = 0; i < invStmts.length; i += 25) {
        await this.db.batch(invStmts.slice(i, i + 25));
      }
      if (clearLegacyArray && parsedMeta && metaRow?.value_json) {
        parsedMeta.invoices = [];
        await this.db
          .prepare("UPDATE platform_meta SET value_json = ? WHERE key = 'global' AND value_json = ?")
          .bind(JSON.stringify(parsedMeta), metaRow.value_json)
          .run();
      }
      cp.invoicesMigrated = true;
      checkpointDirty = true;
    }

    if (checkpointDirty && !options?.deferCheckpointSave) {
      await this.saveBackfillCheckpoint(cp);
    }

    return {
      scheduledPosts,
      autolists,
      memberships,
      invoices,
      planExpiries,
      workspaceMutations,
      completed: cp.indexCompleted && cp.invoicesMigrated
    };
  }

  private async enqueuePendingTokenInvalidations(
    tokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }>
  ): Promise<number> {
    if (tokens.length === 0) return 0;
    const nowIso = new Date().toISOString();
    const unique = new Map(tokens.map((item) => [`${item.kind}:${item.token}`, item]));
    const statements = chunkArray(Array.from(unique), 25).map((chunk) =>
      this.db.prepare(
        `INSERT OR IGNORE INTO pending_token_invalidations (dedup_key, kind, token, created_at)
         VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')}`
      ).bind(...chunk.flatMap(([key, item]) => [key, item.kind, item.token, nowIso]))
    );
    await this.db.batch(statements);
    return statements.length;
  }

  private async drainPendingTokenInvalidations(limit = 200): Promise<{
    invalidated: number;
    remaining: number;
    statements: number;
  }> {
    const rows = await this.db
      .prepare('SELECT dedup_key, kind, token FROM pending_token_invalidations ORDER BY created_at ASC, dedup_key ASC LIMIT ?')
      .bind(limit)
      .all<{ dedup_key: string; kind: string; token: string }>();
    if (rows.results.length === 0) return { invalidated: 0, remaining: 0, statements: 1 };

    let invalidated = 0;
    let statements = 2;
    for (const chunk of chunkArray(rows.results, 40)) {
      const selectTokens = (kind: string) => chunk.filter((row) => row.kind === kind).map((row) => row.token);
      const tokenValues = (tokens: string[]) => tokens.map(() => '?').join(', ');
      const verification = selectTokens('verification');
      const resets = selectTokens('reset');
      const invites = selectTokens('invite');
      const batch: ReturnType<D1DatabaseLike['prepare']>[] = [];
      const countedUpdates: number[] = [];

      if (verification.length > 0) {
        const tokens = [...verification, ...await Promise.all(verification.map(hashStoredToken))];
        const matchingUsers = `SELECT user_id FROM users WHERE verification_token IN (${tokenValues(tokens)})`;
        const now = new Date().toISOString();
        const writeToken = randomToken('rev', 12);
        batch.push(
          this.db.prepare(
            `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
             SELECT user_id, 0, ?, ? FROM users WHERE user_id IN (${matchingUsers})`
          ).bind(writeToken, now, ...tokens),
          this.db.prepare(
            `UPDATE user_revisions SET version = version + 1, write_token = ?, updated_at = ?
             WHERE user_id IN (${matchingUsers})`
          ).bind(writeToken, now, ...tokens)
        );
        countedUpdates.push(batch.length);
        batch.push(this.db.prepare(
          `UPDATE users SET verification_token = NULL
           WHERE verification_token IN (${tokenValues(tokens)}) RETURNING user_id`
        ).bind(...tokens));
      }

      if (resets.length > 0) {
        const hashes = await Promise.all(resets.map(sha256Hex));
        countedUpdates.push(batch.length);
        batch.push(this.db.prepare(
          `UPDATE password_resets SET used = 1
           WHERE used = 0 AND token_hash IN (${tokenValues(hashes)}) RETURNING token_hash`
        ).bind(...hashes));
      }

      if (invites.length > 0) {
        const tokens = [...invites, ...await Promise.all(invites.map(hashStoredToken))];
        countedUpdates.push(batch.length);
        batch.push(this.db.prepare(
          `UPDATE invitations SET status = 'REVOKED'
           WHERE status IN ('PENDING', 'ACCEPTING') AND token IN (${tokenValues(tokens)}) RETURNING token`
        ).bind(...tokens));
      }

      const keys = chunk.map((row) => row.dedup_key);
      batch.push(this.db.prepare(
        `DELETE FROM pending_token_invalidations WHERE dedup_key IN (${tokenValues(keys)})`
      ).bind(...keys));
      // Keep verification clears, revision advances and queue removal in the same transaction.
      const results = await this.db.batch(batch) as Array<{ results?: unknown[] }>;
      for (const index of countedUpdates) invalidated += results[index]?.results?.length ?? 0;
      statements += batch.length;
    }

    const remaining = await this.db.prepare('SELECT COUNT(*) AS cnt FROM pending_token_invalidations')
      .first<{ cnt: number }>();
    return { invalidated, remaining: Number(remaining?.cnt ?? 0), statements };
  }


  private async runScrubHistoricalTelemetryInternal(options?: {
    batchSize?: number;
    eventBatchSize?: number;
    maxPages?: number;
    resetCursor?: boolean;
    maxWorkspaceMutations?: number;
    drainLimit?: number;
    checkpoint?: BackfillCheckpoint;
    deferCheckpointSave?: boolean;
  }): Promise<{
    scrubbedWebEvents: number;
    scrubbedWorkspaces: number;
    invalidatedTokens: number;
    invalidationStatements: number;
    pendingInvalidationsRemaining: number;
    eventsCompleted: boolean;
    workspacesCompleted: boolean;
  }> {
    let scrubbedWebEvents = 0;
    let scrubbedWorkspaces = 0;
    let invalidatedTokens = 0;
    const drainLimit = Math.max(1, options?.drainLimit ?? 200);

    // A scheduled maintenance step drains once, after it has discovered any new tokens.
    const bounded = options?.maxPages !== undefined;
    let pendingRemaining = 0;
    let invalidationStatements = 0;
    const drain = async () => {
      const result = await this.drainPendingTokenInvalidations(drainLimit);
      invalidatedTokens += result.invalidated;
      pendingRemaining = result.remaining;
      invalidationStatements += result.statements;
    };
    if (!bounded) await drain();

    const eventBatchSize = Math.max(10, Math.min(200, options?.eventBatchSize ?? 100));
    const userBatchSize = Math.max(5, Math.min(50, options?.batchSize ?? 20));
    const maxPages = options?.maxPages ?? Number.POSITIVE_INFINITY;
    const maxWorkspaceMutations = options?.maxWorkspaceMutations ?? Number.POSITIVE_INFINITY;
    const cp = options?.checkpoint ?? (await this.loadBackfillCheckpoint());
    if (options?.resetCursor) {
      cp.scrubLastEventId = '';
      cp.scrubEventsCompleted = false;
      cp.scrubLastUserId = 0;
      cp.scrubWorkspacesCompleted = false;
      cp.completed = false;
      cp.completedAt = undefined;
    }

    let checkpointDirty = Boolean(options?.resetCursor);
    let enqueuedAnyTokens = false;

    // 1. Page through suspicious web_events using durable cursor; record exposed tokens BEFORE redacting URLs
    let eventPages = 0;
    while (!cp.scrubEventsCompleted && eventPages < maxPages) {
      const eventsRes = await this.db
        .prepare(
          `SELECT id, path, referrer FROM web_events
           WHERE id > ?
             AND (path LIKE '%?%' OR path LIKE '%#%'
               OR LOWER(path) LIKE '/new-password%'
               OR LOWER(path) LIKE '/activate-%'
               OR LOWER(path) LIKE '/verify-email%'
               OR LOWER(path) LIKE '/oauth%'
               OR LOWER(path) LIKE '/api/v2/auth%'
               OR LOWER(path) LIKE '/api/v2/oauth%'
               OR referrer LIKE '%?%' OR referrer LIKE '%#%'
               OR LOWER(referrer) LIKE '%/new-password%'
               OR LOWER(referrer) LIKE '%/activate-%'
               OR LOWER(referrer) LIKE '%/verify-email%')
           ORDER BY id ASC
           LIMIT ?`
        )
        .bind(cp.scrubLastEventId, eventBatchSize)
        .all<{ id: string; path: string; referrer: string | null }>();

      if (eventsRes.results.length === 0) {
        cp.scrubEventsCompleted = true;
        checkpointDirty = true;
        break;
      }

      const pageTokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];
      const eventRedactions: Array<{ id: string; path: string; referrer: string | null }> = [];
      for (const row of eventsRes.results) {
        cp.scrubLastEventId = row.id;
        pageTokens.push(...extractExposedAuthTokensFromUrl(row.path));
        pageTokens.push(...extractExposedAuthTokensFromUrl(row.referrer));
        const cleanPath = sanitizeTelemetryPath(row.path);
        const cleanRef = sanitizeTelemetryReferrer(row.referrer);
        if (cleanPath !== row.path || cleanRef !== row.referrer) {
          eventRedactions.push({ id: row.id, path: cleanPath, referrer: cleanRef });
          scrubbedWebEvents += 1;
        }
      }

      // Persist the queue before redacting the source URLs so interrupted work can resume.
      if (pageTokens.length > 0) {
        enqueuedAnyTokens = true;
        invalidationStatements += await this.enqueuePendingTokenInvalidations(pageTokens);
        if (!bounded) await drain();
      }

      // Compact multi-row CASE updates: 16 rows per SQL statement (<= 80 bind params, under D1 100-param limit)
      if (eventRedactions.length > 0) {
        const eventStmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
        for (const chunk of chunkArray(eventRedactions, 16)) {
          const pathWhen = chunk.map(() => 'WHEN ? THEN ?').join(' ');
          const refWhen = chunk.map(() => 'WHEN ? THEN ?').join(' ');
          const inPh = chunk.map(() => '?').join(', ');
          const binds: unknown[] = [];
          for (const item of chunk) binds.push(item.id, item.path);
          for (const item of chunk) binds.push(item.id, item.referrer);
          for (const item of chunk) binds.push(item.id);
          eventStmts.push(
            this.db
              .prepare(
                `UPDATE web_events
                 SET path = CASE id ${pathWhen} ELSE path END,
                     referrer = CASE id ${refWhen} ELSE referrer END
                 WHERE id IN (${inPh})`
              )
              .bind(...binds)
          );
        }
        for (let i = 0; i < eventStmts.length; i += 25) {
          await this.db.batch(eventStmts.slice(i, i + 25));
        }
      }

      eventPages += 1;
      checkpointDirty = true;
      if (eventsRes.results.length < eventBatchSize) {
        cp.scrubEventsCompleted = true;
        break;
      }
    }

    // 2. Page through users using durable cursor and apply workspace redactions via lightweight CAS
    let userPages = 0;
    while (!cp.scrubWorkspacesCompleted && userPages < maxPages) {
      const usersRes = await this.db
        .prepare(
          `SELECT u.user_id, u.workspace_json, COALESCE(r.version, 0) AS row_version
           FROM users u
           LEFT JOIN user_revisions r ON r.user_id = u.user_id
           WHERE u.user_id > ?
           ORDER BY u.user_id ASC
           LIMIT ?`
        )
        .bind(cp.scrubLastUserId, userBatchSize)
        .all<{ user_id: number; workspace_json: string; row_version: number }>();

      if (usersRes.results.length === 0) {
        cp.scrubWorkspacesCompleted = true;
        checkpointDirty = true;
        break;
      }

      const pageUserTokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];
      const pendingWorkspacePatches: Array<{
        userId: number;
        expectedVersion: number;
        nextWorkspaceJson: string;
        retryPatcher: (ws: UserAccountRow['workspace']) => boolean;
      }> = [];
      let stoppedEarly = false;

      for (const row of usersRes.results) {
        const uid = Number(row.user_id);
        let ws: UserAccountRow['workspace'];
        try {
          ws = JSON.parse(String(row.workspace_json)) as UserAccountRow['workspace'];
        } catch {
          cp.scrubLastUserId = uid;
          continue;
        }
        if (!Array.isArray(ws.attributionEvents) || ws.attributionEvents.length === 0) {
          cp.scrubLastUserId = uid;
          continue;
        }

        const userTokens: Array<{ kind: 'verification' | 'reset' | 'invite'; token: string }> = [];
        let needsRedaction = false;
        for (const ev of ws.attributionEvents) {
          userTokens.push(...extractExposedAuthTokensFromUrl(ev.path));
          userTokens.push(...extractExposedAuthTokensFromUrl(ev.referral));
          if (
            sanitizeTelemetryPath(ev.path) !== ev.path ||
            sanitizeTelemetryReferrer(ev.referral) !== ev.referral
          ) {
            needsRedaction = true;
          }
        }

        if (needsRedaction && scrubbedWorkspaces + pendingWorkspacePatches.length >= maxWorkspaceMutations) {
          stoppedEarly = true;
          break;
        }

        cp.scrubLastUserId = uid;
        if (userTokens.length > 0) {
          pageUserTokens.push(...userTokens);
        }

        if (needsRedaction) {
          for (const ev of ws.attributionEvents) {
            ev.path = sanitizeTelemetryPath(ev.path);
            ev.referral = sanitizeTelemetryReferrer(ev.referral);
          }
          pendingWorkspacePatches.push({
            userId: uid,
            expectedVersion: Number(row.row_version ?? 0),
            nextWorkspaceJson: JSON.stringify(ws),
            retryPatcher: (freshWs) => {
              let changed = false;
              for (const ev of freshWs.attributionEvents ?? []) {
                const cleanPath = sanitizeTelemetryPath(ev.path);
                const cleanRef = sanitizeTelemetryReferrer(ev.referral);
                if (cleanPath !== ev.path || cleanRef !== ev.referral) {
                  ev.path = cleanPath;
                  ev.referral = cleanRef;
                  changed = true;
                }
              }
              return changed;
            }
          });
        }
      }

      // Persist the queue before redacting workspace URLs.
      if (pageUserTokens.length > 0) {
        enqueuedAnyTokens = true;
        invalidationStatements += await this.enqueuePendingTokenInvalidations(pageUserTokens);
        if (!bounded) await drain();
      }

      if (pendingWorkspacePatches.length > 0) {
        scrubbedWorkspaces += await this.batchPatchWorkspaceJsonAtomic(pendingWorkspacePatches);
      }

      userPages += 1;
      checkpointDirty = true;
      if (stoppedEarly) {
        break;
      }
      if (usersRes.results.length < userBatchSize) {
        cp.scrubWorkspacesCompleted = true;
        break;
      }
    }

    if (bounded || (enqueuedAnyTokens && pendingRemaining > 0)) await drain();

    if (checkpointDirty && !options?.deferCheckpointSave) {
      await this.saveBackfillCheckpoint(cp);
    }

    return {
      scrubbedWebEvents,
      scrubbedWorkspaces,
      invalidatedTokens,
      invalidationStatements,
      pendingInvalidationsRemaining: pendingRemaining,
      eventsCompleted: cp.scrubEventsCompleted,
      workspacesCompleted: cp.scrubWorkspacesCompleted
    };
  }

  private async runMaintenanceStepInternal(options?: {
    userBatchSize?: number;
    eventBatchSize?: number;
    maxPages?: number;
    maxWorkspaceMutations?: number;
    drainLimit?: number;
    checkpoint?: BackfillCheckpoint;
  }): Promise<MaintenanceStepSummary> {
    const cp = options?.checkpoint ?? (await this.loadBackfillCheckpoint());
    const userBatchSize = Math.max(1, Math.min(50, options?.userBatchSize ?? 20));
    const eventBatchSize = Math.max(10, Math.min(200, options?.eventBatchSize ?? 100));
    const maxPages = options?.maxPages ?? 1;
    const totalWorkspaceBudget = options?.maxWorkspaceMutations ?? Number.POSITIVE_INFINITY;
    const drainLimit = options?.drainLimit ?? 10;

    if (cp.completed) {
      const drained = await this.drainPendingTokenInvalidations(drainLimit);
      if (drained.remaining > 0) {
        cp.completed = false;
        cp.completedAt = undefined;
        await this.saveBackfillCheckpoint(cp);
      }
      return {
        pending: drained.remaining > 0,
        completed: drained.remaining === 0,
        scheduledPostsIndexed: 0,
        autolistsIndexed: 0,
        scrubbedWebEvents: 0,
        scrubbedWorkspaces: 0,
        invalidatedTokens: drained.invalidated,
        invalidationStatements: drained.statements,
        pendingInvalidationsRemaining: drained.remaining
      };
    }

    let remainingWorkspaceBudget = totalWorkspaceBudget;
    let scheduledPostsIndexed = 0;
    let autolistsIndexed = 0;
    let ranIndexPass = false;
    if (!cp.indexCompleted || !cp.invoicesMigrated) {
      ranIndexPass = true;
      const idxRes = await this.runBackfillDerivedIndexesInternal({
        batchSize: userBatchSize,
        maxPages,
        maxWorkspaceMutations: remainingWorkspaceBudget,
        checkpoint: cp,
        deferCheckpointSave: true
      });
      scheduledPostsIndexed = idxRes.scheduledPosts;
      autolistsIndexed = idxRes.autolists;
      if (Number.isFinite(remainingWorkspaceBudget)) {
        remainingWorkspaceBudget = Math.max(0, remainingWorkspaceBudget - idxRes.workspaceMutations);
      }
    }

    // Reserve D1 query headroom when indexing ran in the same invocation (which may also unlock due posts):
    // run workspace redaction on the following bounded tick instead of stacking both on one 50-query tick.
    const scrubWorkspaceBudget =
      ranIndexPass && Number.isFinite(remainingWorkspaceBudget) ? 0 : remainingWorkspaceBudget;

    const scrubRes = await this.runScrubHistoricalTelemetryInternal({
      batchSize: userBatchSize,
      eventBatchSize,
      maxPages,
      maxWorkspaceMutations: scrubWorkspaceBudget,
      drainLimit,
      checkpoint: cp,
      deferCheckpointSave: true
    });

    const completed = await this.finalizeCheckpointCompletion(
      cp,
      scrubRes.pendingInvalidationsRemaining
    );

    return {
      pending: !completed,
      completed,
      scheduledPostsIndexed,
      autolistsIndexed,
      scrubbedWebEvents: scrubRes.scrubbedWebEvents,
      scrubbedWorkspaces: scrubRes.scrubbedWorkspaces,
      invalidatedTokens: scrubRes.invalidatedTokens,
      invalidationStatements: scrubRes.invalidationStatements,
      pendingInvalidationsRemaining: scrubRes.pendingInvalidationsRemaining
    };
  }

  async runMaintenanceStep(options?: {
    userBatchSize?: number;
    eventBatchSize?: number;
    maxPages?: number;
    maxWorkspaceMutations?: number;
    drainLimit?: number;
  }): Promise<MaintenanceStepSummary> {
    await this.ensureReady();
    return this.runMaintenanceStepInternal(options);
  }

  async backfillDerivedIndexes(options?: { batchSize?: number }) {
    await this.db.batch(SCHEMA_STATEMENTS.map((sql) => this.db.prepare(sql)));
    const result = await this.runBackfillDerivedIndexesInternal({
      batchSize: options?.batchSize ?? 25,
      resetCursor: true
    });
    const cp = await this.loadBackfillCheckpoint();
    const remRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM pending_token_invalidations')
      .first<{ cnt: number }>();
    await this.finalizeCheckpointCompletion(cp, Number(remRow?.cnt ?? 0));
    return result;
  }

  async scrubHistoricalTelemetry(options?: { batchSize?: number }) {
    await this.ensureReady();
    const res = await this.runScrubHistoricalTelemetryInternal({
      batchSize: options?.batchSize,
      resetCursor: true
    });
    const cp = await this.loadBackfillCheckpoint();
    await this.finalizeCheckpointCompletion(cp, res.pendingInvalidationsRemaining);
    return res;
  }

  async listAllDeletedBrands(): Promise<DeletedBrandAdminEntry[]> {
    await this.ensureReady();
    const deleted: DeletedBrandAdminEntry[] = [];
    let lastUserId = 0;
    const pageSize = 50;
    while (true) {
      const res = await this.db
        .prepare(
          `SELECT user_id, email, name, workspace_json
           FROM users
           WHERE user_id > ?
           ORDER BY user_id ASC
           LIMIT ?`
        )
        .bind(lastUserId, pageSize)
        .all<{ user_id: number; email: string; name: string; workspace_json: string }>();
      if (res.results.length === 0) break;
      for (const row of res.results) {
        lastUserId = Number(row.user_id);
        let ws: UserAccountRow['workspace'];
        try {
          ws = JSON.parse(String(row.workspace_json)) as UserAccountRow['workspace'];
        } catch {
          continue;
        }
        for (const brand of ws.brands ?? []) {
          if (brand.deleted) {
            deleted.push({
              ...brand,
              ownerUserId: lastUserId,
              ownerEmail: String(row.email),
              ownerName: String(row.name)
            });
          }
        }
      }
      if (res.results.length < pageSize) break;
    }
    return deleted;
  }

  async countUsers(): Promise<number> {
    await this.ensureReady();
    const row = await this.db.prepare('SELECT COUNT(*) as cnt FROM users').first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async listUsers() {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT user_id, email, name, plan, status, role, created_at FROM users ORDER BY user_id ASC')
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      userId: Number(r.user_id),
      email: String(r.email),
      name: String(r.name),
      plan: String(r.plan) as UserAccountRow['plan'],
      status: String(r.status) as UserAccountRow['status'],
      role: (String(r.role) === 'ADMIN' ? 'ADMIN' : 'USER') as 'ADMIN' | 'USER',
      createdAt: String(r.created_at)
    }));
  }

  private async runInternalAtomicUserMutation<T>(
    userId: number,
    mutator: (user: UserAccountRow) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>
  ): Promise<{ user: UserAccountRow; value: T } | null> {
    const internalRepo = {
      getUserById: (id: number) => this.getUserByIdInternal(id),
      saveUser: (u: UserAccountRow, opts?: SaveUserOptions) => this.saveUserInternal(u, opts)
    } as PlatformRepository;
    return runAtomicUserMutation(internalRepo, userId, mutator);
  }

  private async getUserByIdInternal(
    userId: number,
    options?: UserHydrationOptions
  ): Promise<UserAccountRow | null> {
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.user_id = ?`
      )
      .bind(userId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const mapped = await mapUserRow(row, this.encryptionKey, this.previousEncryptionKeys);
    return this.hydrateUserChunks(mapped, options);
  }

  async getUserById(userId: number, options?: UserHydrationOptions): Promise<UserAccountRow | null> {
    await this.ensureReady();
    return this.getUserByIdInternal(userId, options);
  }

  async getUserByEmail(email: string, options?: UserHydrationOptions): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.email = ?`
      )
      .bind(email.trim().toLowerCase())
      .first<Record<string, unknown>>();
    if (!row) return null;
    const mapped = await mapUserRow(row, this.encryptionKey, this.previousEncryptionKeys);
    return this.hydrateUserChunks(mapped, options);
  }

  async getUserByApiToken(
    apiToken: string,
    options?: UserHydrationOptions
  ): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const trimmed = apiToken.trim();
    if (!trimmed || isStoredTokenHash(trimmed) || isNonAuthenticableApiToken(trimmed)) {
      return null;
    }
    const hashed = await hashStoredToken(trimmed);
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.api_token = ? OR u.api_token = ?`
      )
      .bind(hashed, trimmed)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const mapped = await mapUserRow(row, this.encryptionKey, this.previousEncryptionKeys);
    return this.hydrateUserChunks(mapped, options);
  }

  async getUserByVerificationToken(token: string): Promise<UserAccountRow | null> {
    await this.ensureReady();
    const trimmed = token.trim();
    if (!trimmed || isStoredTokenHash(trimmed)) {
      return null;
    }
    const hashed = await hashStoredToken(trimmed);
    const row = await this.db
      .prepare(
        `SELECT u.*, COALESCE(r.version, 0) AS row_version
         FROM users u
         LEFT JOIN user_revisions r ON r.user_id = u.user_id
         WHERE u.verification_token = ? OR u.verification_token = ?`
      )
      .bind(hashed, trimmed)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const mapped = await mapUserRow(row, this.encryptionKey, this.previousEncryptionKeys);
    return this.hydrateUserChunks(mapped);
  }

  private async nextSequenceValue(
    seqName: 'user_id' | 'blog_id',
    floor: number,
    existingMaxSql: string
  ): Promise<number> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO id_sequences (name, current_value)
         VALUES (?, MAX(?, COALESCE((${existingMaxSql}), ?)))`
      )
      .bind(seqName, floor, floor)
      .run();

    const updated = await this.db
      .prepare(
        `UPDATE id_sequences
         SET current_value = current_value + 1
         WHERE name = ?
         RETURNING current_value`
      )
      .bind(seqName)
      .first<{ current_value: number }>();

    if (updated?.current_value) {
      return Number(updated.current_value);
    }
    return floor + 1;
  }

  async allocateIds(): Promise<{ userId: number; blogId: number }> {
    const [userId, blogId] = await Promise.all([
      this.nextSequenceValue('user_id', 100000, 'SELECT MAX(user_id) FROM users'),
      this.nextSequenceValue('blog_id', 900000, 'SELECT MAX(blog_id) FROM brands_index')
    ]);
    return { userId, blogId };
  }

  async allocateBlogId(): Promise<number> {
    return this.nextSequenceValue('blog_id', 900000, 'SELECT MAX(blog_id) FROM brands_index');
  }

  async saveUser(user: UserAccountRow, options?: SaveUserOptions): Promise<void> {
    await this.ensureReady();
    return this.saveUserInternal(user, options);
  }


  // Operator-only maintenance. Never cascade an ordinary soft delete.
  async deleteBrand(userId: number, blogId: number, env?: EdgeEnv) {
    const user = await this.getUserById(userId);
    const ws = user?.workspace;
    if (!user || !ws || !ws.brands.some(b => b.blogId === blogId && b.deleted === true) ||
        (await this.getBrandOwner(blogId))?.userId !== userId) {
      throw new Error('Expected a deleted brand owned by this user');
    }
    const flowIds = ws.flows.filter(flow => flow.blogId === blogId).map(flow => flow.id);
    const links = ws.smartLinks.filter(link => link.blogId === blogId).map(link => link.id);
    for (const collection of Object.values(ws)) {
      if (!Array.isArray(collection)) continue;
      for (let i = collection.length - 1; i >= 0; i--) {
        if (collection[i]?.blogId === blogId) collection.splice(i, 1);
      }
    }
    for (const map of [ws.metricsSeries, ws.metricSnapshots, ws.metricAccounts, ws.aiReplyConfigs]) {
      if (map) delete map[String(blogId)];
    }
    ws.teamMembers = ws.teamMembers.filter(member => {
      if (!member.assignedBrands.includes(blogId)) return true;
      member.assignedBrands = member.assignedBrands.filter(id => id !== blogId);
      return member.assignedBrands.length > 0 || member.role === 'OWNER';
    });
    await this.saveUserInternal(user, undefined, { blogId, links, flowIds });
    return this.drainMediaErasure(env);
  }

  async deleteUser(userId: number, env?: EdgeEnv) {
    await this.ensureReady();
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('Invalid user ID');
    await this.db.batch(await this.erasureStatements(userId));
    return this.drainMediaErasure(env);
  }

  private async prepareErasureQueue() {
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS media_erasure_queue (
      id TEXT PRIMARY KEY, r2_key TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)`).run();
  }

  // A failed external delete must survive process restarts. Rotate failures behind untried objects.
  async drainMediaErasure(env?: EdgeEnv) {
    await this.prepareErasureQueue();
    const rows = await this.db.prepare(
      'SELECT id, r2_key FROM media_erasure_queue ORDER BY attempts, id LIMIT 20'
    ).all<{ id: string; r2_key: string }>();
    for (const { id, r2_key: key } of rows.results ?? []) {
      try {
        if (key.startsWith('vps:')) {
          const vps = resolveVpsMediaConfig(env);
          if (!vps) throw new Error('No media server');
          const response = await fetch(`${vps.baseUrl}/internal/objects/${encodeURIComponent(id)}`, {
            method: 'DELETE', headers: { 'X-Voutio-Media-Secret': vps.secret },
            redirect: 'manual', signal: AbortSignal.timeout(5000)
          });
          if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
            await response.body?.cancel?.().catch(() => {});
            throw new Error('Media deletion redirected');
          }
          if (!response.ok || (await response.json() as { ok?: boolean }).ok !== true) {
            throw new Error('Media deletion failed');
          }
        } else {
          if (!env?.MEDIA_BUCKET) throw new Error('No bucket');
          await env.MEDIA_BUCKET.delete(key);
        }
      } catch {
        await this.db.prepare('UPDATE media_erasure_queue SET attempts = attempts + 1 WHERE id = ?').bind(id).run();
        continue;
      }
      await this.db.prepare('DELETE FROM media_erasure_queue WHERE id = ? AND r2_key = ?').bind(id, key).run();
    }
    return (await this.db.prepare('SELECT COUNT(*) AS pending FROM media_erasure_queue')
      .first<{ pending: number }>())!.pending;
  }

  private async erasureStatements(userId: number, brand?: { blogId: number; flowIds: string[]; links: string[]; token: string }) {
    await this.prepareErasureQueue();
    await this.ensureFlowAuxTables();
    const tables = await this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('media_holds','smart_link_counts')"
    ).all<{ name: string }>();
    const exists = (name: string) => tables.results?.some(t => t.name === name);
    const guard = brand ? ' AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)' : '';
    const statement = (sql: string, ...args: (string | number)[]) =>
      this.db.prepare(sql + guard).bind(...args, ...(brand ? [userId, brand.token] : []));
    const owner = brand ? 'user_id = ? AND blog_id = ?' : 'user_id = ?';
    const args = brand ? [userId, brand.blogId] : [userId];
    const blogs = `blog_id IN (SELECT blog_id FROM brands_index WHERE ${owner})`;
    const statements = [
      statement(`INSERT OR IGNORE INTO media_erasure_queue (id, r2_key)
        SELECT id, r2_key FROM media_assets WHERE data_base64 IS NULL AND ${owner}`, ...args),
      statement(`DELETE FROM webhook_event_completions WHERE event_key IN
        (SELECT event_key FROM processed_webhook_events WHERE ${blogs})`, ...args),
      statement(`DELETE FROM flow_delivery_extensions WHERE delivery_key IN
        (SELECT delivery_key FROM pending_flow_deliveries WHERE ${owner})`, ...args),
      statement(`DELETE FROM flow_dedupe_records WHERE delivery_key IN
        (SELECT delivery_key FROM pending_flow_deliveries WHERE ${owner})`, ...args),
      // Permanent reservations can outlive their delivery rows.
      brand
        ? statement('DELETE FROM flow_dedupe_records WHERE flow_id IN (SELECT value FROM json_each(?))',
            JSON.stringify(brand.flowIds))
        : statement(`DELETE FROM flow_dedupe_records WHERE flow_id IN
            (SELECT json_extract(f.value, '$.id') FROM users u, json_each(u.workspace_json, '$.flows') f
             WHERE u.user_id = ?)`, userId),
      brand
        ? statement('DELETE FROM flow_contact_states WHERE blog_id = ?', brand.blogId)
        : statement(`DELETE FROM flow_contact_states WHERE ${blogs}`, ...args),
      statement(`DELETE FROM flow_delivery_receipts WHERE delivery_key IN
        (SELECT delivery_key FROM pending_flow_deliveries WHERE ${owner})`, ...args),
      ...['processed_webhook_events', 'web_events', 'web_event_facts'].map(table =>
        statement(`DELETE FROM ${table} WHERE ${blogs}`, ...args)),
      ...['public_smartlinks', 'public_studio_reports', 'scheduled_posts', 'autolist_schedules',
        'oauth_states', 'oauth_credentials', 'media_assets', 'post_inventory', 'pending_flow_deliveries',
        'brands_index'].map(table => statement(`DELETE FROM ${table} WHERE ${owner}`, ...args))
    ];
    if (brand) {
      statements.push(statement('DELETE FROM brand_memberships WHERE owner_user_id = ? AND blog_id = ?', ...args));
      const invites = `owner_user_id = ? AND EXISTS
        (SELECT 1 FROM json_each(assigned_brands_json) WHERE value = ?)`;
      statements.push(
        statement(`DELETE FROM invitation_links WHERE token IN (SELECT token FROM invitations WHERE ${invites})`, ...args),
        statement(`DELETE FROM invitations WHERE ${invites}`, ...args)
      );
      if (exists('smart_link_counts')) statements.push(statement(
        'DELETE FROM smart_link_counts WHERE user_id = ? AND link_id IN (SELECT value FROM json_each(?))',
        userId, JSON.stringify(brand.links)));
    } else {
      const invites = 'owner_user_id = ? OR email = (SELECT email FROM users WHERE user_id = ?) COLLATE NOCASE';
      statements.push(
        statement('DELETE FROM brand_memberships WHERE owner_user_id = ? OR user_id = ?', userId, userId),
        statement(`DELETE FROM invitation_links WHERE owner_user_id = ? OR token IN
          (SELECT token FROM invitations WHERE ${invites})`, userId, userId, userId),
        statement(`DELETE FROM invitations WHERE ${invites}`, userId, userId),
        statement('DELETE FROM billing_fulfillment_locks WHERE order_id IN (SELECT order_id FROM payment_orders WHERE user_id = ?)', userId),
        ...['sessions', 'password_resets', 'coupon_redemptions', 'invoices', 'payment_orders',
          'user_plan_expiries', 'user_collection_chunks', 'user_thread_message_chunks',
          ...['media_holds', 'smart_link_counts'].filter(exists), 'user_revisions', 'users'].map(table =>
            statement(`DELETE FROM ${table} WHERE user_id = ?`, userId))
      );
    }
    return statements;
  }

  private async saveUserInternal(user: UserAccountRow, options?: SaveUserOptions,
    erase?: { blogId: number; flowIds: string[]; links: string[] }): Promise<void> {
    const now = new Date().toISOString();
    const expectedVersion =
      typeof user.version === 'number' && Number.isFinite(user.version) ? user.version : 0;
    const nextVersion = expectedVersion + 1;
    const writeToken = randomToken('rev', 12);

    user.updatedAt = now;
    user.workspace.user.email = user.email;
    user.workspace.user.name = user.name;
    user.workspace.user.plan = user.plan;
    user.workspace.user.status = user.status;
    user.workspace.user.apiToken = user.apiToken;
    user.workspace.user.totpEnabled = user.totpEnabled;
    user.workspace.user.emailVerified = user.emailVerified;
    if (user.emailVerified) {
      user.workspace.user.emailEverVerified = true;
    }
    user.workspace.user.role = user.role;

    for (const brand of user.workspace.brands) {
      if (!brand.trackingKey) {
        brand.trackingKey = randomToken('bm_trk', 12);
      }
    }

    const emailLower = user.email.trim().toLowerCase();
    const prevChunkState = HYDRATED_CHUNK_STATE.get(user);
    const fullChunkSync = !prevChunkState || !prevChunkState.wasChunked;
    const managePlannerPosts = fullChunkSync || prevChunkState.hydratedCollections.has('plannerPosts');
    const manageDeletedPosts = fullChunkSync || prevChunkState.hydratedCollections.has('deletedPosts');
    const manageInboxThreads = fullChunkSync || prevChunkState.hydratedCollections.has('inboxThreads');
    const manageThreadMessages = fullChunkSync || prevChunkState.hydratedCollections.has('threadMessages');

    // Offload unbounded growing collections (plannerPosts, deletedPosts, inboxThreads headers,
    // and ordered per-thread message pages) into bounded child rows, packing only hydrated collections.
    const plannerChunks = managePlannerPosts ? packCollectionChunks(user.workspace.plannerPosts ?? []) : [];
    const deletedPostChunks = manageDeletedPosts ? packCollectionChunks(user.workspace.deletedPosts ?? []) : [];
    const threadHeaders = manageInboxThreads
      ? (user.workspace.inboxThreads ?? []).map((thread) => ({
          ...thread,
          messages: [] as InboxMessage[],
          _messagesChunked: true
        }))
      : [];
    const inboxChunks = manageInboxThreads ? packCollectionChunks(threadHeaders) : [];
    const threadMessagePages = manageThreadMessages
      ? (user.workspace.inboxThreads ?? []).map((thread) => ({
          threadId: thread.id,
          pages: packMessagePages(thread.messages ?? [])
        }))
      : [];
    // SEC-16: Never persist plaintext API tokens inside workspace_json; hash long-lived API and
    // verification tokens in SQLite/D1 columns while keeping non-authenticable unique placeholders.
    const storedApiToken = !user.apiToken || !user.apiToken.trim()
      ? `${UNISSUED_API_TOKEN_PREFIX}${user.userId}:${randomToken('', 12)}`
      : isNonAuthenticableApiToken(user.apiToken) || isStoredTokenHash(user.apiToken)
        ? user.apiToken.trim()
        : await hashStoredToken(user.apiToken);
    const storedVerificationToken = user.verificationToken?.trim()
      ? isStoredTokenHash(user.verificationToken)
        ? user.verificationToken.trim()
        : await hashStoredToken(user.verificationToken)
      : null;

    const workspaceForUserRow = {
      ...user.workspace,
      user: {
        ...user.workspace.user,
        apiToken: ''
      },
      plannerPosts: [],
      deletedPosts: [],
      inboxThreads: [],
      _chunkedCollections: true
    };
    const workspaceJson = JSON.stringify(workspaceForUserRow);
    if (new TextEncoder().encode(workspaceJson).byteLength > 1_850_000) {
      throw Object.assign(new Error('Workspace exceeds the inline storage limit. Archive unused records.'), { statusCode: 413 });
    }
    const storedTotpSecret = user.totpSecret
      ? await encryptAtRest(user.totpSecret, this.encryptionKey, {
          requireKey: this.requireEncryptionKey
        })
      : null;
    const upsertCred = options?.upsertOAuthCredential;
    const storedUpsertCred =
      upsertCred && upsertCred.userId === user.userId
        ? {
            row: upsertCred,
            accessToken: await encryptAtRest(upsertCred.accessToken, this.encryptionKey, {
              requireKey: this.requireEncryptionKey
            }),
            refreshToken: upsertCred.refreshToken
              ? await encryptAtRest(upsertCred.refreshToken, this.encryptionKey, {
                  requireKey: this.requireEncryptionKey
                })
              : null
          }
        : null;
    const reqSessionHash = options?.requireActiveSessionHash?.trim() || '';
    const consumeResetHash = options?.consumePasswordResetTokenHash?.trim() || '';
    const extraPredicates: string[] = [];
    const extraBinds: unknown[] = [];
    if (reqSessionHash) {
      extraPredicates.push(
        `EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
      );
      extraBinds.push(reqSessionHash, user.userId);
    }
    if (consumeResetHash) {
      extraPredicates.push(
        `EXISTS (SELECT 1 FROM password_resets WHERE token_hash = ? AND user_id = ? AND used = 0 AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
      );
      extraBinds.push(consumeResetHash, user.userId);
    }
    const reqScheduleClaim = options?.requireScheduledPostClaim;
    if (reqScheduleClaim?.postId && reqScheduleClaim.claimToken) {
      extraPredicates.push(
        `EXISTS (SELECT 1 FROM scheduled_posts WHERE post_id = ? AND user_id = ? AND claim_token = ?)`
      );
      extraBinds.push(reqScheduleClaim.postId, user.userId, reqScheduleClaim.claimToken);
    }
    const disconnect = options?.disconnectCredential;
    if (disconnect) {
      extraPredicates.push(`NOT EXISTS (SELECT 1 FROM oauth_credentials WHERE blog_id = ? AND network = ?
        AND (user_id != ? OR updated_at IS NOT ?))`);
      extraBinds.push(disconnect.blogId, disconnect.network, user.userId, disconnect.updatedAt);
    }
    const extraWhereClause = extraPredicates.length > 0 ? ` AND ${extraPredicates.join(' AND ')}` : '';
    const revStmt =
      expectedVersion === 0
        ? extraPredicates.length > 0
          ? this.db
              .prepare(
                `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
                 SELECT ?, 1, ?, ?
                 WHERE ${extraPredicates.join(' AND ')}`
              )
              .bind(user.userId, writeToken, now, ...extraBinds)
          : this.db
              .prepare(
                `INSERT OR IGNORE INTO user_revisions (user_id, version, write_token, updated_at)
                 VALUES (?, 1, ?, ?)`
              )
              .bind(user.userId, writeToken, now)
        : this.db
            .prepare(
              `UPDATE user_revisions
               SET version = ?, write_token = ?, updated_at = ?
               WHERE user_id = ? AND version = ?${extraWhereClause}`
            )
            .bind(nextVersion, writeToken, now, user.userId, expectedVersion, ...extraBinds);

    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [revStmt];
    // Legacy users can lack a revision. Only their primary key may already exist;
    // other unique conflicts must roll back the entire batch.
    if (expectedVersion === 0) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO users (
              user_id, email, name, password_hash, password_salt, api_token, totp_secret, totp_enabled,
              plan, status, email_verified, verification_token, role, workspace_json, created_at, updated_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
            ON CONFLICT(user_id) DO NOTHING`
          )
          .bind(
            user.userId,
            emailLower,
            user.name,
            user.passwordHash,
            user.passwordSalt,
            storedApiToken,
            storedTotpSecret,
            user.totpEnabled ? 1 : 0,
            user.plan,
            user.status,
            user.emailVerified ? 1 : 0,
            storedVerificationToken,
            user.role,
            workspaceJson,
            user.createdAt,
            now,
            user.userId,
            writeToken
          )
      );
    }
    stmts.push(
      this.db
        .prepare(
          `UPDATE users SET
            email = ?,
            name = ?,
            password_hash = ?,
            password_salt = ?,
            api_token = ?,
            totp_secret = ?,
            totp_enabled = ?,
            plan = ?,
            status = ?,
            email_verified = ?,
            verification_token = ?,
            role = ?,
            workspace_json = ?,
            updated_at = ?
          WHERE user_id = ?
            AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
        )
        .bind(
          emailLower,
          user.name,
          user.passwordHash,
          user.passwordSalt,
          storedApiToken,
          storedTotpSecret,
          user.totpEnabled ? 1 : 0,
          user.plan,
          user.status,
          user.emailVerified ? 1 : 0,
          storedVerificationToken,
          user.role,
          workspaceJson,
          now,
          user.userId,
          user.userId,
          writeToken
        )
    );

    // Compare each compact projection inside the same revision-guarded batch.
    // Avoid a separate round trip or one statement per workspace item.
    const syncIndex = (table: string, key: string, fields: string[], rows: unknown[][],
      extra = '', conflict = key, protect = '') => {
      const data = JSON.stringify(rows);
      if (new TextEncoder().encode(data).length > 1_850_000) {
        throw Object.assign(new Error('Workspace index exceeds storage limit.'), { statusCode: 413 });
      }
      const guard = 'EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)';
      const columns = [key, ...fields];
      const changed = fields.map(field => table + '.' + field + ' IS NOT excluded.' + field).join(' OR ');
      const assignments = fields.map(field => field + ' = excluded.' + field).join(', ');
      const projection = columns.map((_, index) => "json_extract(value, '$[" + index + "]')").join(', ');
      stmts.push(
        this.db.prepare(`DELETE FROM ${table} WHERE user_id = ? ${extra}
          AND ${key} NOT IN (SELECT json_extract(value, '$[0]') FROM json_each(?)) AND ${guard}`)
          .bind(user.userId, data, user.userId, writeToken)
      );
      if (!rows.length) return;
      stmts.push(
        this.db.prepare(`INSERT INTO ${table} (${columns.join(', ')}, user_id, updated_at)
          SELECT ${projection}, ?, ? FROM json_each(?) WHERE ${guard}
          ON CONFLICT(${conflict}) DO UPDATE SET ${assignments}, updated_at = excluded.updated_at
          WHERE ${table}.user_id = excluded.user_id ${protect} AND (${changed})`)
          .bind(user.userId, now, data, user.userId, writeToken)
      );
    };

    for (const brand of user.workspace.brands) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO brands_index (blog_id, user_id, tracking_key, domain, updated_at)
             SELECT ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
             ON CONFLICT(blog_id) DO UPDATE SET
               tracking_key = excluded.tracking_key,
               domain = excluded.domain,
               updated_at = excluded.updated_at
             WHERE brands_index.user_id = excluded.user_id`
          )
          .bind(
            brand.blogId,
            user.userId,
            brand.trackingKey,
            brand.websiteDomain || null,
            now,
            user.userId,
            writeToken
          )
      );
    }

    syncIndex('public_smartlinks', 'slug', ['blog_id', 'link_id'],
      user.workspace.smartLinks.map(link => [link.slug.trim().toLowerCase(), link.blogId, link.id]));
    syncIndex('public_studio_reports', 'report_id', ['blog_id'],
      user.workspace.studioReports.filter(rep => rep.publicEnabled && rep.shareToken)
        .map(rep => [rep.shareToken!, rep.blogId]));

    // Sync ONLY changed chunks of hydrated collections atomically under the same write_token guard.
    // Profile or brand edits that do not modify inbox/planner history emit zero chunk deletes/inserts.
    if (fullChunkSync) {
      stmts.push(
        this.db
          .prepare(
            `DELETE FROM user_collection_chunks
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, user.userId, writeToken)
      );
    }
    const writeCollectionChunksDelta = (
      collection: 'plannerPosts' | 'deletedPosts' | 'inboxThreads',
      chunks: string[]
    ) => {
      const prevChunks = fullChunkSync ? null : prevChunkState?.collections[collection] ?? [];
      if (prevChunks !== null && chunks.length < prevChunks.length) {
        stmts.push(
          this.db
            .prepare(
              `DELETE FROM user_collection_chunks
               WHERE user_id = ? AND collection = ? AND chunk_index >= ?
                 AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
            )
            .bind(user.userId, collection, chunks.length, user.userId, writeToken)
        );
      }
      for (let idx = 0; idx < chunks.length; idx += 1) {
        if (prevChunks !== null && prevChunks[idx] === chunks[idx]) continue;
        stmts.push(
          this.db
            .prepare(
              `INSERT OR REPLACE INTO user_collection_chunks (
                 user_id, collection, chunk_index, payload_json, updated_at
               )
               SELECT ?, ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
            )
            .bind(user.userId, collection, idx, chunks[idx], now, user.userId, writeToken)
        );
      }
    };
    if (managePlannerPosts) writeCollectionChunksDelta('plannerPosts', plannerChunks);
    if (manageDeletedPosts) writeCollectionChunksDelta('deletedPosts', deletedPostChunks);
    if (manageInboxThreads) writeCollectionChunksDelta('inboxThreads', inboxChunks);

    const nextThreadMessagesSnapshot = new Map<string, string[]>();
    if (manageThreadMessages) {
      if (fullChunkSync) {
        stmts.push(
          this.db
            .prepare(
              `DELETE FROM user_thread_message_chunks
               WHERE user_id = ?
                 AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
            )
            .bind(user.userId, user.userId, writeToken)
        );
        for (const entry of threadMessagePages) {
          nextThreadMessagesSnapshot.set(
            entry.threadId,
            entry.pages.map((p) => p.payloadJson)
          );
          for (let idx = 0; idx < entry.pages.length; idx += 1) {
            const page = entry.pages[idx];
            stmts.push(
              this.db
                .prepare(
                  `INSERT OR REPLACE INTO user_thread_message_chunks (
                     user_id, thread_id, chunk_index, first_message_id, last_message_id, payload_json, updated_at
                   )
                   SELECT ?, ?, ?, ?, ?, ?, ?
                   WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
                )
                .bind(
                  user.userId,
                  entry.threadId,
                  idx,
                  page.firstMessageId,
                  page.lastMessageId,
                  page.payloadJson,
                  now,
                  user.userId,
                  writeToken
                )
            );
          }
        }
      } else {
        const prevThreads = prevChunkState?.threadMessages ?? new Map<string, string[]>();
        const currentThreadIds = new Set<string>();
        for (const entry of threadMessagePages) {
          currentThreadIds.add(entry.threadId);
          const nextPayloads = entry.pages.map((p) => p.payloadJson);
          if (nextPayloads.length > 0) {
            nextThreadMessagesSnapshot.set(entry.threadId, nextPayloads);
          }
          const prevPages = prevThreads.get(entry.threadId) ?? [];
          if (nextPayloads.length < prevPages.length) {
            stmts.push(
              this.db
                .prepare(
                  `DELETE FROM user_thread_message_chunks
                   WHERE user_id = ? AND thread_id = ? AND chunk_index >= ?
                     AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
                )
                .bind(user.userId, entry.threadId, nextPayloads.length, user.userId, writeToken)
            );
          }
          for (let idx = 0; idx < entry.pages.length; idx += 1) {
            if (prevPages[idx] === nextPayloads[idx]) continue;
            const page = entry.pages[idx];
            stmts.push(
              this.db
                .prepare(
                  `INSERT OR REPLACE INTO user_thread_message_chunks (
                     user_id, thread_id, chunk_index, first_message_id, last_message_id, payload_json, updated_at
                   )
                   SELECT ?, ?, ?, ?, ?, ?, ?
                   WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
                )
                .bind(
                  user.userId,
                  entry.threadId,
                  idx,
                  page.firstMessageId,
                  page.lastMessageId,
                  page.payloadJson,
                  now,
                  user.userId,
                  writeToken
                )
            );
          }
        }
        for (const prevThreadId of prevThreads.keys()) {
          if (!currentThreadIds.has(prevThreadId)) {
            stmts.push(
              this.db
                .prepare(
                  `DELETE FROM user_thread_message_chunks
                   WHERE user_id = ? AND thread_id = ?
                     AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
                )
                .bind(user.userId, prevThreadId, user.userId, writeToken)
            );
          }
        }
      }
    }

    const activeBrandIds = new Set<number>();
    const brandTzMap = new Map<number, string>();
    for (const brand of user.workspace.brands) {
      brandTzMap.set(brand.blogId, brand.timezone || 'UTC');
      if (!brand.deleted) activeBrandIds.add(brand.blogId);
    }

    syncIndex('autolist_schedules', 'autolist_id', ['blog_id', 'next_run_at', 'active'],
      user.workspace.autolists.filter(al => al.active && al.entries?.length && al.nextRunAt && activeBrandIds.has(al.blogId))
        .map(al => [al.id, al.blogId, al.nextRunAt, 1]), '', 'user_id, autolist_id');
    if (managePlannerPosts) {
      syncIndex('scheduled_posts', 'post_id', ['blog_id', 'scheduled_at', 'status'],
        user.workspace.plannerPosts.filter(post => post.status === 'SCHEDULED' && activeBrandIds.has(post.blogId))
          .map(post => [post.id, post.blogId, zonedLocalToUtcIso(post.scheduledAt, brandTzMap.get(post.blogId) || 'UTC')
            || post.scheduledAt, 'SCHEDULED']),
        "AND status != 'PUBLISHING'", 'user_id, post_id', "AND scheduled_posts.status NOT IN ('PUBLISHING', 'RECONCILE_HOLD')");
    }

    // Sync user_plan_expiries index so cron only loads accounts with due expirations
    if (user.role !== 'ADMIN' && user.plan !== 'FREE' && user.status === 'ACTIVE') {
      const expiresAt =
        user.workspace.user.trialActive && user.workspace.user.trialEndsAt
          ? user.workspace.user.trialEndsAt
          : user.workspace.user.validUntil || '2099-12-31T23:59:59.000Z';
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO user_plan_expiries (user_id, expires_at)
             SELECT ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, expiresAt, user.userId, writeToken)
      );
    } else {
      stmts.push(
        this.db
          .prepare(
            `DELETE FROM user_plan_expiries
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, user.userId, writeToken)
      );
    }

    if (consumeResetHash) {
      stmts.push(
        this.db
          .prepare(
            `UPDATE password_resets
             SET used = 1
             WHERE token_hash = ? AND user_id = ? AND used = 0
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(consumeResetHash, user.userId, user.userId, writeToken)
      );
    }

    if (options?.deleteAllPasswordResetsForUser) {
      stmts.push(
        this.db
          .prepare(
            `DELETE FROM password_resets
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
          )
          .bind(user.userId, user.userId, writeToken)
      );
    }

    if (disconnect) {
      stmts.push(this.db.prepare(
        `DELETE FROM oauth_credentials WHERE blog_id = ? AND network = ? AND user_id = ? AND updated_at = ?
         AND EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)`
      ).bind(disconnect.blogId, disconnect.network, user.userId, disconnect.updatedAt, user.userId, writeToken));
    }
    if (storedUpsertCred) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO oauth_credentials (
               blog_id, user_id, network, access_token, refresh_token, expires_at, account_id, account_handle, updated_at
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM user_revisions WHERE user_id = ? AND write_token = ?)
             ON CONFLICT(blog_id, network) DO UPDATE SET
               user_id = excluded.user_id,
               access_token = excluded.access_token,
               refresh_token = excluded.refresh_token,
               expires_at = excluded.expires_at,
               account_id = excluded.account_id,
               account_handle = excluded.account_handle,
               updated_at = excluded.updated_at`
          )
          .bind(
            storedUpsertCred.row.blogId,
            storedUpsertCred.row.userId,
            storedUpsertCred.row.network,
            storedUpsertCred.accessToken,
            storedUpsertCred.refreshToken,
            storedUpsertCred.row.expiresAt,
            storedUpsertCred.row.accountId,
            storedUpsertCred.row.accountHandle,
            storedUpsertCred.row.updatedAt,
            user.userId,
            writeToken
          )
      );
    }

    if (erase) stmts.push(...await this.erasureStatements(user.userId, { ...erase, token: writeToken }));
    stmts.push(
      this.db
        .prepare('SELECT version, write_token FROM user_revisions WHERE user_id = ?')
        .bind(user.userId)
    );

    const batchResults = await this.db.batch(stmts);
    const verifyRes = batchResults[batchResults.length - 1] as
      | { results?: Array<{ version?: number; write_token?: string }> }
      | undefined;
    const committed = verifyRes?.results?.[0];
    if (!committed || String(committed.write_token) !== writeToken) {
      if (reqSessionHash) {
        const sess = await this.db
          .prepare(
            `SELECT 1 AS ok FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
          )
          .bind(reqSessionHash, user.userId)
          .first<{ ok: number }>();
        if (!sess) {
          throw new SavePreconditionError('SESSION_REVOKED', 'Session is no longer active.');
        }
      }
      if (consumeResetHash) {
        const rst = await this.db
          .prepare(
            `SELECT 1 AS ok FROM password_resets WHERE token_hash = ? AND user_id = ? AND used = 0 AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
          )
          .bind(consumeResetHash, user.userId)
          .first<{ ok: number }>();
        if (!rst) {
          throw new SavePreconditionError('RESET_TOKEN_CONSUMED', 'Password reset token was already used or expired.');
        }
      }
      if (reqScheduleClaim?.postId && reqScheduleClaim.claimToken) {
        const claimRow = await this.db
          .prepare('SELECT 1 AS ok FROM scheduled_posts WHERE post_id = ? AND user_id = ? AND claim_token = ?')
          .bind(reqScheduleClaim.postId, user.userId, reqScheduleClaim.claimToken)
          .first<{ ok: number }>();
        if (!claimRow) {
          throw new SavePreconditionError('SCHEDULE_CLAIM_LOST', 'Scheduled post publish claim is no longer held.');
        }
      }
      throw new WorkspaceConflictError(user.userId);
    }

    user.version = Number(committed.version ?? nextVersion);
    HYDRATED_CHUNK_STATE.set(user, {
      wasChunked: true,
      hydratedCollections: fullChunkSync
        ? new Set(['plannerPosts', 'deletedPosts', 'inboxThreads', 'threadMessages'])
        : new Set(prevChunkState.hydratedCollections),
      collections: {
        plannerPosts: managePlannerPosts ? plannerChunks : prevChunkState?.collections.plannerPosts ?? [],
        deletedPosts: manageDeletedPosts ? deletedPostChunks : prevChunkState?.collections.deletedPosts ?? [],
        inboxThreads: manageInboxThreads ? inboxChunks : prevChunkState?.collections.inboxThreads ?? []
      },
      threadMessages: manageThreadMessages ? nextThreadMessagesSnapshot : prevChunkState?.threadMessages
    });
  }

  async createSession(session: SessionRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at, ip, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        session.tokenHash,
        session.userId,
        session.expiresAt,
        session.ip,
        session.userAgent,
        session.createdAt
      )
      .run();
  }

  async getSession(tokenHash: string): Promise<SessionRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM sessions WHERE token_hash = ?')
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    if (String(row.expires_at) <= new Date().toISOString()) {
      await this.deleteSession(tokenHash);
      return null;
    }
    return {
      tokenHash: String(row.token_hash),
      userId: Number(row.user_id),
      expiresAt: String(row.expires_at),
      ip: row.ip ? String(row.ip) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      createdAt: String(row.created_at)
    };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }

  async deleteUserSessions(userId: number): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  }

  async createPasswordReset(reset: PasswordResetRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO password_resets (token_hash, user_id, expires_at, used, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(reset.tokenHash, reset.userId, reset.expiresAt, reset.used ? 1 : 0, reset.createdAt)
      .run();
  }

  async getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM password_resets WHERE token_hash = ?')
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      tokenHash: String(row.token_hash),
      userId: Number(row.user_id),
      expiresAt: String(row.expires_at),
      used: Boolean(row.used),
      createdAt: String(row.created_at)
    };
  }

  async markPasswordResetUsed(tokenHash: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('UPDATE password_resets SET used = 1 WHERE token_hash = ?').bind(tokenHash).run();
  }

  async deleteUserPasswordResets(userId: number): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId).run();
  }

  async createInvitation(inv: InvitationRow, memberId?: string): Promise<void> {
    await this.ensureReady();
    const storedToken = await hashStoredToken(inv.token);
    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [
      this.db
        .prepare(
          `INSERT OR REPLACE INTO invitations (token, owner_user_id, email, name, role, kind, assigned_brands_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          storedToken,
          inv.ownerUserId,
          inv.email.toLowerCase(),
          inv.name,
          inv.role,
          inv.kind,
          JSON.stringify(inv.assignedBrands),
          inv.status,
          inv.createdAt
        )
    ];
    const resolvedMemberId = memberId ?? inv.memberId;
    if (resolvedMemberId) {
      stmts.push(
        this.db
          .prepare(
            `INSERT OR REPLACE INTO invitation_links (member_id, owner_user_id, token)
             VALUES (?, ?, ?)`
          )
          .bind(resolvedMemberId, inv.ownerUserId, storedToken)
      );
    }
    await this.db.batch(stmts);
  }

  async getInvitation(token: string): Promise<InvitationRow | null> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const row = await this.db
      .prepare(
        `SELECT i.*, l.member_id
         FROM invitations i
         LEFT JOIN invitation_links l ON l.token = i.token
         WHERE i.token = ? OR i.token = ?`
      )
      .bind(hashed, token)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const rawStatus = String(row.status);
    const status: InvitationRow['status'] =
      rawStatus === 'ACCEPTED' || rawStatus === 'ACCEPTING' || rawStatus === 'REVOKED'
        ? rawStatus
        : 'PENDING';
    return {
      token: String(row.token),
      ownerUserId: Number(row.owner_user_id),
      email: String(row.email),
      name: String(row.name),
      role: String(row.role) as InvitationRow['role'],
      kind: String(row.kind) as InvitationRow['kind'],
      assignedBrands: JSON.parse(String(row.assigned_brands_json || '[]')),
      status,
      createdAt: String(row.created_at),
      memberId: row.member_id ? String(row.member_id) : null
    };
  }

  async claimInvitationAcceptance(
    token: string,
    maxAgeMs = DEFAULT_INVITATION_MAX_AGE_MS
  ): Promise<'claimed' | 'not_found' | 'already_accepted' | 'revoked' | 'expired' | 'in_progress'> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const cutoffIso = new Date(Date.now() - maxAgeMs).toISOString();
    const claimedRow = await this.db
      .prepare(
        `UPDATE invitations
         SET status = 'ACCEPTING'
         WHERE (token = ? OR token = ?) AND status = 'PENDING' AND created_at > ?
         RETURNING token`
      )
      .bind(hashed, token, cutoffIso)
      .first<{ token: string }>();
    if (claimedRow?.token) return 'claimed';

    const existing = await this.db
      .prepare('SELECT status, created_at FROM invitations WHERE token = ? OR token = ?')
      .bind(hashed, token)
      .first<{ status: string; created_at: string }>();
    if (!existing) return 'not_found';
    if (existing.status === 'ACCEPTED') return 'already_accepted';
    if (existing.status === 'REVOKED') return 'revoked';
    if (existing.status === 'ACCEPTING') return 'in_progress';
    if (existing.created_at <= cutoffIso) return 'expired';
    return 'in_progress';
  }

  async releaseInvitationClaim(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    await this.db
      .prepare("UPDATE invitations SET status = 'PENDING' WHERE (token = ? OR token = ?) AND status = 'ACCEPTING'")
      .bind(hashed, token)
      .run();
  }

  async markInvitationAccepted(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    await this.db
      .prepare("UPDATE invitations SET status = 'ACCEPTED' WHERE (token = ? OR token = ?) AND status IN ('PENDING', 'ACCEPTING')")
      .bind(hashed, token)
      .run();
  }

  async revokeInvitation(token: string): Promise<void> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    await this.db
      .prepare("UPDATE invitations SET status = 'REVOKED' WHERE (token = ? OR token = ?) AND status IN ('PENDING', 'ACCEPTING')")
      .bind(hashed, token)
      .run();
  }

  async revokeInvitationsForMember(
    ownerUserId: number,
    memberId: string,
    email: string
  ): Promise<number> {
    await this.ensureReady();
    const normalizedEmail = email.trim().toLowerCase();
    const res = await this.db
      .prepare(
        `UPDATE invitations
         SET status = 'REVOKED'
         WHERE owner_user_id = ?
           AND status IN ('PENDING', 'ACCEPTING')
           AND (
             LOWER(email) = ?
             OR token IN (SELECT token FROM invitation_links WHERE member_id = ? AND owner_user_id = ?)
           )
         RETURNING token`
      )
      .bind(ownerUserId, normalizedEmail, memberId, ownerUserId)
      .all<{ token: string }>();
    return res.results.length;
  }

  async getBrandOwner(blogId: number): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM brands_index WHERE blog_id = ?')
      .bind(blogId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      trackingKey: String(row.tracking_key),
      domain: row.domain ? String(row.domain) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async getBrandByTrackingKey(trackingKey: string): Promise<BrandIndexRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM brands_index WHERE tracking_key = ?')
      .bind(trackingKey)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      trackingKey: String(row.tracking_key),
      domain: row.domain ? String(row.domain) : null,
      updatedAt: String(row.updated_at)
    };
  }

  private smartLinkSchemaReady = false;

  async smartLinkCounts(userId: number, linkId: string, increment?: string) {
    await this.ensureReady();
    if (!this.smartLinkSchemaReady) {
      await this.db.prepare(`CREATE TABLE IF NOT EXISTS smart_link_counts (
  user_id INTEGER NOT NULL,
  link_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, link_id, metric)
)`).run();
      this.smartLinkSchemaReady = true;
    }
    if (increment) {
      await this.db.prepare(`INSERT INTO smart_link_counts (user_id, link_id, metric, total)
        VALUES (?, ?, ?, 1) ON CONFLICT(user_id, link_id, metric) DO UPDATE SET total = total + 1`)
        .bind(userId, linkId, increment).run();
    }
    const rows = await this.db.prepare('SELECT metric, total FROM smart_link_counts WHERE user_id = ? AND link_id = ?')
      .bind(userId, linkId).all<{ metric: string; total: number }>();
    return new Map((rows.results ?? []).map(row => [row.metric, row.total]));
  }

  async getPublicSmartLinkOwner(slug: string) {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM public_smartlinks WHERE slug = ?')
      .bind(slug.toLowerCase())
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      linkId: String(row.link_id)
    };
  }

  async getPublicStudioReportOwner(reportId: string) {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM public_studio_reports WHERE report_id = ?')
      .bind(reportId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      blogId: Number(row.blog_id)
    };
  }

  async insertWebEvent(ev: WebEventRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT INTO web_events (
          id, blog_id, visitor_id, session_id, event_type, path, event_name,
          utm_source, utm_medium, referrer, country_code, country_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        ev.id,
        ev.blogId,
        ev.visitorId,
        ev.sessionId,
        ev.eventType,
        ev.path,
        ev.eventName,
        ev.utmSource,
        ev.utmMedium,
        ev.referrer,
        ev.countryCode,
        ev.countryName,
        ev.createdAt
      )
      .run();
  }

  async insertWebEventOnce(ev: WebEventRow): Promise<boolean> {
    await this.ensureReady();
    const inserted = await this.db
      .prepare(
        `INSERT INTO web_events (
          id, blog_id, visitor_id, session_id, event_type, path, event_name,
          utm_source, utm_medium, referrer, country_code, country_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
        RETURNING id`
      )
      .bind(
        ev.id,
        ev.blogId,
        ev.visitorId,
        ev.sessionId,
        ev.eventType,
        ev.path,
        ev.eventName,
        ev.utmSource,
        ev.utmMedium,
        ev.referrer,
        ev.countryCode,
        ev.countryName,
        ev.createdAt
      )
      .first<{ id: string }>();
    return Boolean(inserted);
  }

  async hasBrandWebEvents(blogId: number): Promise<boolean> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT 1 AS hit FROM web_events
         WHERE blog_id = ?
           AND ${BRAND_TRAFFIC_SQL}
         LIMIT 1`
      )
      .bind(blogId)
      .first<{ hit: number }>();
    return Boolean(row?.hit);
  }

  async listWebEventsSince(blogId: number, sinceIso: string, limit = 500): Promise<WebEventRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT * FROM web_events WHERE blog_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`
      )
      .bind(blogId, sinceIso, limit)
      .all<Record<string, unknown>>();
    return res.results.map(mapWebEventRow);
  }

  async countBrandWebEvents(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM web_events
         WHERE blog_id = ? AND created_at >= ?
           AND ${BRAND_TRAFFIC_SQL}`
      )
      .bind(blogId, sinceIso)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async aggregateRealtimeWebEvents(
    blogId: number,
    since30mIso: string,
    since5mIso: string
  ): Promise<RealtimeAggregation> {
    await this.ensureReady();
    const batchResults = await this.db.batch([
      this.db
        .prepare(
          `SELECT
             COUNT(DISTINCT CASE WHEN created_at >= ? THEN visitor_id END) AS active_visitors,
             COALESCE(SUM(CASE WHEN ${WEB_PAGEVIEW_SQL} THEN 1 ELSE 0 END), 0) AS page_views_30m,
             COUNT(DISTINCT CASE
               WHEN country_code IS NOT NULL AND country_code != '' AND country_code != '${UNKNOWN_COUNTRY_CODE}'
               THEN country_code END) AS active_countries
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?
             AND ${BRAND_TRAFFIC_SQL}`
        )
        .bind(since5mIso, blogId, since30mIso),
      this.db
        .prepare(
          `SELECT
             COALESCE(NULLIF(path, ''), '/') AS path,
             COUNT(DISTINCT visitor_id) AS visitors
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?
             AND ${BRAND_TRAFFIC_SQL}
             AND ${SOURCE_PAGE_PATH_SQL}
           GROUP BY COALESCE(NULLIF(path, ''), '/')
           ORDER BY visitors DESC, path ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso),
      this.db
        .prepare(
          `SELECT source, COUNT(DISTINCT visitor_id) AS visitors
           FROM (
             SELECT
               visitor_id,
               CASE
                 WHEN is_utm = 1 THEN raw_source
                 WHEN raw_source IS NULL OR raw_source = '' THEN 'Direct / None'
                 WHEN ${referrerHostSql('host_and_port')} = '' THEN 'Direct / None'
                 ELSE ${referrerHostSql('host_and_port')}
               END AS source
             FROM (
               SELECT
                 visitor_id,
                 is_utm,
                 raw_source,
                 CASE
                   WHEN raw_source IS NULL THEN ''
                   WHEN instr(raw_source, '/') > 0 THEN substr(raw_source, 1, instr(raw_source, '/') - 1)
                   ELSE raw_source
                 END AS host_and_port
               FROM (
                 SELECT
                   visitor_id,
                   CASE
                     WHEN utm_source IS NOT NULL AND trim(utm_source) != '' AND lower(trim(utm_source)) != 'direct' THEN 1
                     ELSE 0
                   END AS is_utm,
                   CASE
                     WHEN utm_source IS NOT NULL AND trim(utm_source) != '' AND lower(trim(utm_source)) != 'direct'
                       THEN trim(utm_source)
                     WHEN referrer IS NOT NULL AND trim(referrer) != ''
                       THEN CASE
                         WHEN instr(trim(referrer), '://') > 0
                           THEN substr(trim(referrer), instr(trim(referrer), '://') + 3)
                         ELSE trim(referrer)
                       END
                     ELSE NULL
                   END AS raw_source
                 FROM web_events
                 WHERE blog_id = ? AND created_at >= ?
                   AND ${BRAND_TRAFFIC_SQL}
               )
             )
           )
           GROUP BY source
           ORDER BY visitors DESC, source ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso),
      this.db
        .prepare(
          `SELECT
             COALESCE(NULLIF(country_code, ''), 'UN') AS code,
             COALESCE(NULLIF(MAX(country_name), ''), 'Unknown') AS country,
             COUNT(DISTINCT visitor_id) AS visitors
           FROM web_events
           WHERE blog_id = ? AND created_at >= ?
             AND ${BRAND_TRAFFIC_SQL}
           GROUP BY COALESCE(NULLIF(country_code, ''), 'UN')
           ORDER BY visitors DESC, code ASC
           LIMIT 8`
        )
        .bind(blogId, since30mIso)
    ]);

    const summaryRes = batchResults[0] as { results?: Array<Record<string, unknown>> } | undefined;
    const pagesRes = batchResults[1] as { results?: Array<Record<string, unknown>> } | undefined;
    const refsRes = batchResults[2] as { results?: Array<Record<string, unknown>> } | undefined;
    const countriesRes = batchResults[3] as { results?: Array<Record<string, unknown>> } | undefined;

    const summaryRow = summaryRes?.results?.[0];
    return {
      activeVisitors: Number(summaryRow?.active_visitors ?? 0),
      pageViewsLast30m: Number(summaryRow?.page_views_30m ?? 0),
      topActivePages: (pagesRes?.results ?? []).map((r) => ({
        path: String(r.path || '/'),
        visitors: Number(r.visitors ?? 0)
      })),
      topReferrers: (refsRes?.results ?? []).map((r) => ({
        source: String(r.source || 'Direct / None'),
        visitors: Number(r.visitors ?? 0)
      })),
      countries: (countriesRes?.results ?? []).map((r) => ({
        country: String(r.country || 'Unknown'),
        code: String(r.code || 'UN'),
        visitors: Number(r.visitors ?? 0)
      })),
      activeCountries: Number(summaryRow?.active_countries ?? 0)
    };
  }

  async aggregateWebDailyMetrics(
    blogId: number,
    sinceIso: string,
    untilIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<DailyMetricPoint[]> {
    await this.ensureReady();
    // One range scan; each row is mapped to its local calendar day (UTC when no mapping is given).
    const dayExpr = localDaySqlExpr('created_at', daySegments?.length ? daySegments : [{ untilIso: null, offsetMinutes: 0 }]);
    const res = await this.db
      .prepare(
        `SELECT
           ${dayExpr} AS date,
           COALESCE(SUM(CASE WHEN ${WEB_PAGEVIEW_SQL} THEN 1 ELSE 0 END), 0) AS impressions,
           COUNT(DISTINCT visitor_id) AS reach,
           COUNT(DISTINCT visitor_id) AS followers,
           COALESCE(SUM(CASE WHEN ${WEB_INTERACTION_SQL} THEN 1 ELSE 0 END), 0) AS interactions,
           COALESCE(SUM(CASE WHEN ${WEB_CLICK_SQL} THEN 1 ELSE 0 END), 0) AS clicks
         FROM web_events
         WHERE blog_id = ? AND created_at >= ? AND created_at <= ?
           AND ${BRAND_TRAFFIC_SQL}
         GROUP BY ${dayExpr}
         ORDER BY date ASC`
      )
      .bind(blogId, sinceIso, untilIso)
      .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      date: String(r.date),
      impressions: Number(r.impressions ?? 0),
      reach: Number(r.reach ?? 0),
      followers: Number(r.followers ?? 0),
      interactions: Number(r.interactions ?? 0),
      clicks: Number(r.clicks ?? 0)
    }));
  }

  async aggregateWebEventFacts(
    blogId: number,
    sinceIso: string,
    untilExclusiveIso: string,
    daySegments?: Array<{ untilIso: string | null; offsetMinutes: number }>
  ): Promise<Array<{ date: string; impressions: number; interactions: number; clicks: number }>> {
    await this.ensureReady();
    const dayExpr = localDaySqlExpr('bucket', daySegments?.length ? daySegments : [{ untilIso: null, offsetMinutes: 0 }]);
    const res = await this.withWebFactsTable(() => this.db
      .prepare(
        `SELECT ${dayExpr} AS date,
                COALESCE(SUM(impressions), 0) AS impressions,
                COALESCE(SUM(interactions), 0) AS interactions,
                COALESCE(SUM(clicks), 0) AS clicks
         FROM web_event_facts
         WHERE blog_id = ? AND bucket >= ? AND bucket < ?
         GROUP BY ${dayExpr}
         ORDER BY date ASC`
      )
      .bind(blogId, factBucketOf(sinceIso), untilExclusiveIso)
      .all<Record<string, unknown>>());
    return res.results.map((r) => ({
      date: String(r.date),
      impressions: Number(r.impressions ?? 0),
      interactions: Number(r.interactions ?? 0),
      clicks: Number(r.clicks ?? 0)
    }));
  }

  /**
   * `web_event_facts` is created by migration 0009 (applied before each deploy) and by the fresh
   * schema. It is deliberately not part of the cold-start schema check, which would replay the whole
   * schema batch. If the table is somehow absent, it is created on first use and the call retried.
   */
  private async withWebFactsTable<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (!/no such table: web_event_facts/i.test(err instanceof Error ? err.message : String(err))) throw err;
      await this.db.batch(
        SCHEMA_STATEMENTS.filter((sql) => /web_event_facts|idx_web_events_created/.test(sql)).map((sql) =>
          this.db.prepare(sql)
        )
      );
      return run();
    }
  }

  async getWebHistoryCoverage(): Promise<{ retainedFromIso: string | null }> {
    await this.ensureReady();
    const row = await this.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'web_event_facts_v1'")
      .first<{ value_json: string }>();
    try {
      const parsed = row?.value_json ? (JSON.parse(row.value_json) as { retainedFromIso?: unknown }) : null;
      return { retainedFromIso: typeof parsed?.retainedFromIso === 'string' ? parsed.retainedFromIso : null };
    } catch {
      return { retainedFromIso: null };
    }
  }

  /**
   * `post_inventory` is created by migration 0010 and by the fresh schema. Like `web_event_facts`,
   * it is created lazily on first use if absent instead of replaying the full schema batch on cold start.
   */
  private async withPostInventoryTable<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (!/no such table: post_inventory/i.test(err instanceof Error ? err.message : String(err))) throw err;
      await this.db.batch(
        SCHEMA_STATEMENTS.filter((sql) => /post_inventory|idx_post_inventory_/.test(sql)).map((sql) =>
          this.db.prepare(sql)
        )
      );
      return run();
    }
  }

  async upsertPostInventory(userId: number, rows: EvolutionPostRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.ensureReady();

    // Collapse duplicates within the incoming batch first so each key is written once.
    const groups = new Map<string, { blogId: number; network: NetworkKey; byKey: Map<string, EvolutionPostRow> }>();
    for (const row of rows) {
      const groupKey = `${row.blogId}|${row.network}`;
      let group = groups.get(groupKey);
      if (!group) {
        group = { blogId: row.blogId, network: row.network, byKey: new Map() };
        groups.set(groupKey, group);
      }
      const postKey = postInventoryKeyOf(row);
      const prev = group.byKey.get(postKey);
      group.byKey.set(postKey, prev ? mergePostRowPair(prev, row) : row);
    }

    const nowIso = new Date().toISOString();
    const writeStmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
    const storedPayload = "(CASE WHEN json_valid(post_inventory.payload_json) THEN post_inventory.payload_json ELSE '{}' END)";

    for (const group of groups.values()) {
      const keys = Array.from(group.byKey.keys());
      const existingByKey = new Map<string, EvolutionPostRow>();
      for (const keyChunk of chunkArray(keys, MAX_SQL_IN_PARAMS)) {
        const placeholders = keyChunk.map(() => '?').join(', ');
        const res = await this.withPostInventoryTable(() =>
          this.db
            .prepare(
              `SELECT post_key, payload_json FROM post_inventory
               WHERE blog_id = ? AND network = ? AND post_key IN (${placeholders})`
            )
            .bind(group.blogId, group.network, ...keyChunk)
            .all<{ post_key: string; payload_json: string }>()
        );
        for (const r of res.results) {
          try {
            existingByKey.set(String(r.post_key), JSON.parse(String(r.payload_json)) as EvolutionPostRow);
          } catch {
            // Ignore malformed legacy payload; incoming row replaces it.
          }
        }
      }

      const mergedEntries: Array<{ postKey: string; row: EvolutionPostRow }> = [];
      for (const [postKey, incoming] of group.byKey.entries()) {
        const prev = existingByKey.get(postKey);
        mergedEntries.push({
          postKey,
          row: prev ? mergePostRowPair(prev, incoming) : incoming
        });
      }

      // 9 bound params per row: 10 rows = 90 params (strictly under Cloudflare D1's 100-param limit).
      for (const chunk of chunkArray(mergedEntries, 10)) {
        const valuesSql = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const binds: unknown[] = [];
        for (const { postKey, row } of chunk) {
          binds.push(
            userId,
            row.blogId,
            row.network,
            postKey,
            providerPostIdOf(row) ?? null,
            row.accountId ?? null,
            postInstant(row),
            JSON.stringify(row),
            nowIso
          );
        }
        writeStmts.push(
          this.db
            .prepare(
              `INSERT INTO post_inventory
                 (user_id, blog_id, network, post_key, provider_post_id, account_id, published_time, payload_json, updated_at)
               VALUES ${valuesSql}
               ON CONFLICT(blog_id, network, post_key) DO UPDATE SET
                 user_id = excluded.user_id,
                 provider_post_id = COALESCE(excluded.provider_post_id, post_inventory.provider_post_id),
                 account_id = COALESCE(excluded.account_id, post_inventory.account_id),
                 published_time = CASE
                   WHEN (COALESCE(json_extract(${storedPayload}, '$.metricsSource'), '') != 'published_not_yet_measured') AND
                     (json_extract(excluded.payload_json, '$.metricsSource') = 'published_not_yet_measured' OR
                       COALESCE(json_extract(${storedPayload}, '$.observedAt'), '') >
                       COALESCE(json_extract(excluded.payload_json, '$.observedAt'), ''))
                   THEN COALESCE(post_inventory.published_time, excluded.published_time)
                   ELSE excluded.published_time
                 END,
                 payload_json = json_patch(
                   CASE
                     WHEN (COALESCE(json_extract(${storedPayload}, '$.metricsSource'), '') != 'published_not_yet_measured') AND
                       (json_extract(excluded.payload_json, '$.metricsSource') = 'published_not_yet_measured' OR
                         COALESCE(json_extract(${storedPayload}, '$.observedAt'), '') >
                         COALESCE(json_extract(excluded.payload_json, '$.observedAt'), ''))
                     THEN ${storedPayload} ELSE excluded.payload_json
                   END,
                   json_patch('{}', json_object(
                     'plannerPostId', COALESCE(json_extract(excluded.payload_json, '$.plannerPostId'),
                       json_extract(${storedPayload}, '$.plannerPostId')),
                     'accountId', COALESCE(excluded.account_id, post_inventory.account_id),
                     'providerPostId', COALESCE(excluded.provider_post_id, post_inventory.provider_post_id),
                     'telegramChatId', COALESCE(json_extract(excluded.payload_json, '$.telegramChatId'),
                       json_extract(${storedPayload}, '$.telegramChatId')),
                     'publishedTime', COALESCE(json_extract(excluded.payload_json, '$.publishedTime'),
                       json_extract(${storedPayload}, '$.publishedTime'))
                   ))
                 ),
                 updated_at = excluded.updated_at`
            )
            .bind(...binds)
        );
      }
    }

    if (writeStmts.length > 0) {
      await this.withPostInventoryTable(() => this.db.batch(writeStmts));
    }
  }

  async postInventoryDepth(blogId: number, network?: NetworkKey) {
    await this.ensureReady();
    const result = await this.withPostInventoryTable(() =>
      this.db.prepare(`SELECT network, account_id AS accountId, MIN(published_time) AS oldest, COUNT(*) AS count
        FROM post_inventory WHERE blog_id = ? ${network ? 'AND network = ?' : ''}
        GROUP BY network, account_id`)
        .bind(...(network ? [blogId, network] : [blogId])).all<PostInventoryDepth>()
    );
    return result.results;
  }

  async earliestStoryDay(blogId: number, network: NetworkKey, timezone: string, accountId?: string) {
    await this.ensureReady();
    // Date-only legacy posts keep their calendar day. Compare the two minima in brand time.
    const result = await this.withPostInventoryTable(() =>
      this.db.prepare(`SELECT MIN(published_time) AS oldest, json_extract(post, '$.publishedTime') IS NOT NULL AS timed
        FROM (
          SELECT published_time, CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END AS post
          FROM post_inventory WHERE blog_id = ? AND network = ?
            AND (? IS NULL OR account_id IS NULL OR account_id = '' OR account_id = ?)
        ) WHERE json_extract(post, '$.id') IS NOT NULL AND (
          json_extract(post, '$.contentKind') = 'story' OR (
            COALESCE(json_extract(post, '$.contentKind'), '') = ''
            AND COALESCE(json_extract(post, '$.collaboratorHandle'), '') = ''
            AND (json_extract(post, '$.format') LIKE '%story%' OR json_extract(post, '$.format') LIKE '%stories%')
          )
        ) GROUP BY timed`)
        .bind(blogId, network, accountId || null, accountId || null).all<{ oldest: string; timed: number }>()
    );
    return result.results.map(({ oldest, timed }) =>
      postLocalDate({ publishedAt: oldest, publishedTime: timed ? oldest : undefined }, timezone)
    ).sort()[0] ?? null;
  }

  async listPostInventory(
    blogId: number,
    options?: { network?: NetworkKey; sinceIso?: string; untilIso?: string; limit?: number; allPages?: boolean }
  ): Promise<EvolutionPostRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(2000, Math.floor(options?.limit ?? 1000)));
    const clauses = ['blog_id = ?'];
    const binds: unknown[] = [blogId];
    if (options?.network) {
      clauses.push('network = ?');
      binds.push(options.network);
    }
    if (options?.sinceIso) {
      clauses.push('published_time >= ?');
      binds.push(options.sinceIso);
    }
    if (options?.untilIso) {
      clauses.push('published_time <= ?');
      binds.push(options.untilIso);
    }
    const out: EvolutionPostRow[] = [];
    type Row = { published_time: string; network: NetworkKey; post_key: string; payload_json: string };
    let cursor: Row | undefined;
    // Include the entire primary key in the cursor. Hundreds of posts can share one timestamp.
    for (;;) {
      const where = [...clauses];
      const args = [...binds];
      if (cursor) {
        where.push('(published_time, network, post_key) < (?, ?, ?)');
        args.push(cursor.published_time, cursor.network, cursor.post_key);
      }
      const res = await this.withPostInventoryTable(() =>
        this.db.prepare(`SELECT published_time, network, post_key, payload_json FROM post_inventory
          WHERE ${where.join(' AND ')}
          ORDER BY published_time DESC, network DESC, post_key DESC LIMIT ?`)
          .bind(...args, limit).all<Row>()
      );
      for (const r of res.results) {
        try {
          const row = JSON.parse(r.payload_json) as EvolutionPostRow;
          if (!row?.id || row.blogId !== blogId || row.network !== r.network || !row.publishedAt) {
            markInventoryIncomplete(out, r.network);
          } else out.push(row);
        } catch {
          markInventoryIncomplete(out, r.network);
        }
      }
      if (!options?.allPages || res.results.length < limit) break;
      cursor = res.results[res.results.length - 1];
    }
    return out;
  }

  async listRecentBrandEvents(blogIds: number[], limit = 15): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    if (blogIds.length <= MAX_SQL_IN_PARAMS) {
      const placeholders = blogIds.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT * FROM web_events WHERE blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
        )
        .bind(...blogIds, limit)
        .all<Record<string, unknown>>();
      return res.results.map(mapWebEventRow);
    }
    const merged: WebEventRow[] = [];
    for (const chunk of chunkArray(blogIds, MAX_SQL_IN_PARAMS)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT * FROM web_events WHERE blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
        )
        .bind(...chunk, limit)
        .all<Record<string, unknown>>();
      merged.push(...res.results.map(mapWebEventRow));
    }
    return merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  async countUniqueVisitorsSince(blogId: number, sinceIso: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT COUNT(DISTINCT visitor_id) as cnt FROM web_events
         WHERE blog_id = ? AND created_at >= ?
           AND ${BRAND_TRAFFIC_SQL}`
      )
      .bind(blogId, sinceIso)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async countUniqueVisitorsInRange(blogId: number, sinceIso: string, untilIso: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT COUNT(DISTINCT visitor_id) as cnt FROM web_events
         WHERE blog_id = ? AND created_at >= ? AND created_at <= ?
           AND ${BRAND_TRAFFIC_SQL}`
      )
      .bind(blogId, sinceIso, untilIso)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async listVisitorEvents(blogIds: number[], visitorId: string, limit = 50): Promise<WebEventRow[]> {
    await this.ensureReady();
    if (blogIds.length === 0) return [];
    if (blogIds.length <= MAX_SQL_IN_PARAMS) {
      const placeholders = blogIds.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT * FROM web_events WHERE visitor_id = ? AND blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
        )
        .bind(visitorId, ...blogIds, limit)
        .all<Record<string, unknown>>();
      return res.results.map(mapWebEventRow);
    }
    const merged: WebEventRow[] = [];
    for (const chunk of chunkArray(blogIds, MAX_SQL_IN_PARAMS)) {
      const placeholders = chunk.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT * FROM web_events WHERE visitor_id = ? AND blog_id IN (${placeholders}) ORDER BY created_at DESC LIMIT ?`
        )
        .bind(visitorId, ...chunk, limit)
        .all<Record<string, unknown>>();
      merged.push(...res.results.map(mapWebEventRow));
    }
    return merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  async saveOAuthState(row: OAuthStateRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_states (state, user_id, blog_id, network, code_verifier, redirect_origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.state,
        row.userId,
        row.blogId,
        row.network,
        row.codeVerifier,
        row.redirectOrigin,
        row.createdAt
      )
      .run();
  }

  async consumeOAuthState(state: string): Promise<OAuthStateRow | null> {
    await this.ensureReady();
    const cutoffIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const row = await this.db
      .prepare(
        `DELETE FROM oauth_states
         WHERE state = ? AND created_at > ?
         RETURNING state, user_id, blog_id, network, code_verifier, redirect_origin, created_at`
      )
      .bind(state, cutoffIso)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      state: String(row.state),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      network: String(row.network) as NetworkKey,
      codeVerifier: row.code_verifier ? String(row.code_verifier) : null,
      redirectOrigin: String(row.redirect_origin),
      createdAt: String(row.created_at)
    };
  }

  async saveOAuthCredential(row: OAuthCredentialRow, expected?: OAuthCredentialRow): Promise<void> {
    await this.ensureReady();
    const storedAccessToken = await encryptAtRest(row.accessToken, this.encryptionKey, {
      requireKey: this.requireEncryptionKey
    });
    const storedRefreshToken = row.refreshToken
      ? await encryptAtRest(row.refreshToken, this.encryptionKey, {
          requireKey: this.requireEncryptionKey
        })
      : null;
    if (expected) {
      // Encrypted values have random nonces. Check the plaintext snapshot, then
      // condition the write on the exact ciphertext observed, including rotation.
      const prev = await this.db.prepare('SELECT * FROM oauth_credentials WHERE blog_id = ? AND network = ?')
        .bind(row.blogId, row.network).first<Record<string, string | null>>();
      if (!prev || !prev.access_token || Number(prev.user_id) !== expected.userId || prev.account_id !== expected.accountId ||
          await decryptAtRest(prev.access_token, this.encryptionKey, this.previousEncryptionKeys) !== expected.accessToken ||
          (prev.refresh_token ? await decryptAtRest(prev.refresh_token, this.encryptionKey, this.previousEncryptionKeys) : null) !== expected.refreshToken) {
        throw new Error('Channel changed during refresh.');
      }
      const saved = await this.db.prepare(`UPDATE oauth_credentials
        SET access_token = ?, refresh_token = ?, expires_at = ?, updated_at = ?
        WHERE user_id = ? AND blog_id = ? AND network = ? AND account_id IS ?
          AND access_token = ? AND refresh_token IS ? RETURNING blog_id`)
        .bind(storedAccessToken, storedRefreshToken, row.expiresAt, row.updatedAt, row.userId, row.blogId,
          row.network, prev.account_id, prev.access_token, prev.refresh_token).first();
      if (!saved) throw new Error('Channel changed during refresh.');
      return;
    }
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO oauth_credentials (
          blog_id, user_id, network, access_token, refresh_token, expires_at, account_id, account_handle, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.blogId,
        row.userId,
        row.network,
        storedAccessToken,
        storedRefreshToken,
        row.expiresAt,
        row.accountId,
        row.accountHandle,
        row.updatedAt
      )
      .run();
  }

  async getOAuthCredential(blogId: number, network: NetworkKey): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE blog_id = ? AND network = ?')
      .bind(blogId, network)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const accessToken = await decryptAtRest(
      String(row.access_token),
      this.encryptionKey,
      this.previousEncryptionKeys
    );
    const refreshToken = row.refresh_token
      ? await decryptAtRest(
          String(row.refresh_token),
          this.encryptionKey,
          this.previousEncryptionKeys
        )
      : null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      network: String(row.network) as NetworkKey,
      accessToken,
      refreshToken,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      accountId: row.account_id ? String(row.account_id) : null,
      accountHandle: row.account_handle ? String(row.account_handle) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async listOAuthCredentialsByBlog(blogId: number): Promise<OAuthCredentialRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE blog_id = ?')
      .bind(blogId)
      .all<Record<string, unknown>>();
    return Promise.all(
      res.results.map(async (row) => {
        const accessToken = await decryptAtRest(
          String(row.access_token),
          this.encryptionKey,
          this.previousEncryptionKeys
        );
        const refreshToken = row.refresh_token
          ? await decryptAtRest(
              String(row.refresh_token),
              this.encryptionKey,
              this.previousEncryptionKeys
            )
          : null;
        return {
          blogId: Number(row.blog_id),
          userId: Number(row.user_id),
          network: String(row.network) as NetworkKey,
          accessToken,
          refreshToken,
          expiresAt: row.expires_at ? String(row.expires_at) : null,
          accountId: row.account_id ? String(row.account_id) : null,
          accountHandle: row.account_handle ? String(row.account_handle) : null,
          updatedAt: String(row.updated_at)
        };
      })
    );
  }

  async listStaleOAuthCredentials(
    cutoffIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<Array<{ userId: number; blogId: number; network: NetworkKey; updatedAt: string }>> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(20, Math.floor(options?.limit ?? 1)));
    const hasUser = typeof options?.onlyUserId === 'number';
    const sql = hasUser
      ? `SELECT user_id, blog_id, network, updated_at
         FROM oauth_credentials
         WHERE updated_at <= ? AND user_id = ?
         ORDER BY updated_at ASC
         LIMIT ?`
      : `SELECT user_id, blog_id, network, updated_at
         FROM oauth_credentials
         WHERE updated_at <= ?
         ORDER BY updated_at ASC
         LIMIT ?`;
    const binds = hasUser ? [cutoffIso, options!.onlyUserId, limit] : [cutoffIso, limit];
    const res = await this.db
      .prepare(sql)
      .bind(...binds)
      .all<Record<string, unknown>>();
    return res.results.map((row) => ({
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      network: String(row.network) as NetworkKey,
      updatedAt: String(row.updated_at)
    }));
  }

  async touchOAuthCredentialSync(blogId: number, network: NetworkKey, syncedAtIso: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('UPDATE oauth_credentials SET updated_at = ? WHERE blog_id = ? AND network = ?')
      .bind(syncedAtIso, blogId, network)
      .run();
  }

  async deleteOAuthCredential(blogId: number, network: NetworkKey): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('DELETE FROM oauth_credentials WHERE blog_id = ? AND network = ?')
      .bind(blogId, network)
      .run();
  }

  async findOAuthCredentialByAccountId(
    network: NetworkKey,
    accountId: string
  ): Promise<OAuthCredentialRow | null> {
    await this.ensureReady();
    const cleanId = accountId.trim();
    if (!cleanId) return null;
    const row = await this.db
      .prepare('SELECT * FROM oauth_credentials WHERE network = ? AND account_id = ? LIMIT 1')
      .bind(network, cleanId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const accessToken = await decryptAtRest(
      String(row.access_token),
      this.encryptionKey,
      this.previousEncryptionKeys
    );
    const refreshToken = row.refresh_token
      ? await decryptAtRest(
          String(row.refresh_token),
          this.encryptionKey,
          this.previousEncryptionKeys
        )
      : null;
    return {
      blogId: Number(row.blog_id),
      userId: Number(row.user_id),
      network: String(row.network) as NetworkKey,
      accessToken,
      refreshToken,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
      accountId: row.account_id ? String(row.account_id) : null,
      accountHandle: row.account_handle ? String(row.account_handle) : null,
      updatedAt: String(row.updated_at)
    };
  }

  async listReconciliationHolds(userId: number): Promise<string[]> {
    await this.ensureReady();
    const rows = await this.db.prepare(
      "SELECT post_id FROM scheduled_posts WHERE user_id = ? AND status = 'RECONCILE_HOLD'"
    ).bind(userId).all<{ post_id: string }>();
    return (rows.results ?? []).map(row => row.post_id);
  }

  async listDueScheduledPosts(
    nowIso: string,
    options?: { onlyUserId?: number; staleSeconds?: number; limit?: number }
  ): Promise<ScheduledPostIndexRow[]> {
    await this.ensureReady();
    const staleSeconds = options?.staleSeconds ?? 120;
    const staleIso = new Date(Date.parse(nowIso) - staleSeconds * 1000).toISOString();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));

    const res =
      typeof options?.onlyUserId === 'number'
        ? await this.db
            .prepare(
              `SELECT post_id, user_id, blog_id, scheduled_at, status, claimed_at
               FROM scheduled_posts
               WHERE user_id = ?
                 AND scheduled_at <= ?
                 AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))
               ORDER BY scheduled_at ASC
               LIMIT ?`
            )
            .bind(options.onlyUserId, nowIso, staleIso, limit)
            .all<Record<string, unknown>>()
        : await this.db
            .prepare(
              `SELECT post_id, user_id, blog_id, scheduled_at, status, claimed_at
               FROM scheduled_posts
               WHERE scheduled_at <= ?
                 AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))
               ORDER BY scheduled_at ASC
               LIMIT ?`
            )
            .bind(nowIso, staleIso, limit)
            .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      postId: String(r.post_id),
      userId: Number(r.user_id),
      blogId: Number(r.blog_id),
      scheduledAt: String(r.scheduled_at),
      status: String(r.status) as ScheduledPostIndexRow['status'],
      claimedAt: r.claimed_at ? String(r.claimed_at) : null
    }));
  }

  async claimScheduledPost(postId: string, staleSeconds = 120, ownerId?: number): Promise<string | null> {
    await this.ensureReady();
    if (ownerId === undefined) {
      const match = await this.db.prepare('SELECT min(user_id) AS id FROM scheduled_posts WHERE post_id = ? HAVING count(*) = 1')
        .bind(postId).first<{ id: number }>();
      if (!match) return null;
      ownerId = match.id;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = ownerId + ':' + randomToken('pub', 16);

    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'PUBLISHING', claimed_at = ?, claim_token = ?, updated_at = ?
           WHERE post_id = ? AND user_id = ?
             AND (status = 'SCHEDULED' OR (status = 'PUBLISHING' AND claimed_at <= ?))`
        )
        .bind(nowIso, claimToken, nowIso, postId, ownerId, staleIso),
      this.db
        .prepare('SELECT claim_token FROM scheduled_posts WHERE post_id = ? AND user_id = ?')
        .bind(postId, ownerId)
    ]);

    const checkRes = results[1] as { results?: Array<{ claim_token?: string }> } | undefined;
    return String(checkRes?.results?.[0]?.claim_token || '') === claimToken ? claimToken : null;
  }

  async renewPublishClaim(postId: string, claimToken: string): Promise<boolean> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    const updated = await this.db.prepare(
      `UPDATE scheduled_posts SET claimed_at = ?, updated_at = ?
       WHERE post_id = ? AND claim_token = ? AND user_id = ? AND status = 'PUBLISHING' RETURNING post_id`
    ).bind(nowIso, nowIso, postId, claimToken, Number(claimToken.split(':')[0]) || -1).first();
    return Boolean(updated);
  }

  async claimManualPostPublish(params: {
    postId: string;
    userId: number;
    blogId: number;
    scheduledAt: string;
    staleSeconds?: number;
  }): Promise<string | null> {
    await this.ensureReady();
    const staleSeconds = params.staleSeconds ?? 120;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = params.userId + ':' + randomToken('pub', 16);

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR IGNORE INTO scheduled_posts (
             post_id, user_id, blog_id, scheduled_at, status, claimed_at, claim_token, updated_at
           ) VALUES (?, ?, ?, ?, 'FAILED', NULL, NULL, ?)`
        )
        .bind(params.postId, params.userId, params.blogId, params.scheduledAt, nowIso),
      this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'PUBLISHING', claimed_at = ?, claim_token = ?, updated_at = ?
           WHERE post_id = ? AND user_id = ?
             AND status NOT IN ('PUBLISHED', 'RECONCILE_HOLD')
             AND (status != 'PUBLISHING' OR claimed_at <= ?)`
        )
        .bind(nowIso, claimToken, nowIso, params.postId, params.userId, staleIso),
      this.db
        .prepare('SELECT claim_token FROM scheduled_posts WHERE post_id = ? AND user_id = ?')
        .bind(params.postId, params.userId)
    ]);

    const checkRes = results[2] as { results?: Array<{ claim_token?: string }> } | undefined;
    return String(checkRes?.results?.[0]?.claim_token || '') === claimToken ? claimToken : null;
  }

  async finalizeScheduledPost(
    postId: string,
    claimToken: string,
    finalStatus: 'PUBLISHED' | 'FAILED' | 'SCHEDULED' | 'RECONCILE_HOLD',
    rescheduleAtIso?: string,
    expectedWorkspaceVersion?: number
  ): Promise<boolean> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    const ownerUserId = Number(claimToken.split(':')[0]) || -1;
    if (expectedWorkspaceVersion !== undefined) {
      const committed = await this.db.prepare(
        `UPDATE scheduled_posts
         SET status = ?, scheduled_at = COALESCE(?, scheduled_at),
             claimed_at = NULL, claim_token = NULL, updated_at = ?
         WHERE post_id = ? AND claim_token = ? AND user_id = ?
           AND COALESCE((SELECT version FROM user_revisions WHERE user_id = scheduled_posts.user_id), 0) = ?
         RETURNING post_id`
      ).bind(finalStatus, rescheduleAtIso ?? null, nowIso, postId, claimToken, ownerUserId, expectedWorkspaceVersion).first();
      return committed !== null;
    }
    if (finalStatus === 'SCHEDULED' && rescheduleAtIso) {
      const committed = await this.db
        .prepare(
          `UPDATE scheduled_posts
           SET status = 'SCHEDULED', scheduled_at = ?, claimed_at = NULL, claim_token = NULL, updated_at = ?
           WHERE post_id = ? AND claim_token = ? AND user_id = ?
           RETURNING post_id`
        )
        .bind(rescheduleAtIso, nowIso, postId, claimToken, ownerUserId)
        .first();
      return committed !== null;
    }
    const committed = await this.db
      .prepare(
        `UPDATE scheduled_posts
         SET status = ?, claim_token = NULL, updated_at = ?
         WHERE post_id = ? AND claim_token = ? AND user_id = ?
         RETURNING post_id`
      )
      .bind(finalStatus, nowIso, postId, claimToken, ownerUserId)
      .first();
    return committed !== null;
  }

  async releaseScheduledPostClaimFromCommittedPost(
    postId: string,
    claimToken: string
  ): Promise<'PUBLISHED' | 'FAILED' | 'SCHEDULED' | null> {
    await this.ensureReady();
    // One statement: the committed post status is read from the stored planner collection in the
    // same step that releases the claim, so a workspace save cannot land in between. Posts live
    // in user_collection_chunks once a workspace has been saved by this version; the inline
    // workspace_json copy is only consulted for a row that has no chunked post.
    const committedStatus = `COALESCE(
      (SELECT json_extract(j.value, '$.status')
         FROM user_collection_chunks c, json_each(c.payload_json) j
        WHERE c.user_id = scheduled_posts.user_id AND c.collection = 'plannerPosts'
          AND json_extract(j.value, '$.id') = scheduled_posts.post_id
        LIMIT 1),
      (SELECT json_extract(j.value, '$.status')
         FROM users u, json_each(u.workspace_json, '$.plannerPosts') j
        WHERE u.user_id = scheduled_posts.user_id
          AND json_extract(j.value, '$.id') = scheduled_posts.post_id
        LIMIT 1),
      '')`;
    const released = await this.db
      .prepare(
        `UPDATE scheduled_posts
         SET status = CASE ${committedStatus}
               WHEN 'SCHEDULED' THEN 'SCHEDULED'
               WHEN 'PUBLISHED' THEN 'PUBLISHED'
               ELSE 'FAILED' END,
             claimed_at = NULL, claim_token = NULL, updated_at = ?
         WHERE post_id = ? AND claim_token = ? AND user_id = ?
         RETURNING status`
      )
      .bind(new Date().toISOString(), postId, claimToken, Number(claimToken.split(':')[0]) || -1)
      .first<{ status?: string }>();
    const status = released?.status;
    return status === 'SCHEDULED' || status === 'PUBLISHED' || status === 'FAILED' ? status : null;
  }

  async listDueAutoLists(
    nowIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<AutoListScheduleIndexRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const res =
      typeof options?.onlyUserId === 'number'
        ? await this.db
            .prepare(
              `SELECT autolist_id, user_id, blog_id, next_run_at
               FROM autolist_schedules
               WHERE user_id = ? AND active = 1 AND next_run_at <= ?
               ORDER BY next_run_at ASC
               LIMIT ?`
            )
            .bind(options.onlyUserId, nowIso, limit)
            .all<Record<string, unknown>>()
        : await this.db
            .prepare(
              `SELECT autolist_id, user_id, blog_id, next_run_at
               FROM autolist_schedules
               WHERE active = 1 AND next_run_at <= ?
               ORDER BY next_run_at ASC
               LIMIT ?`
            )
            .bind(nowIso, limit)
            .all<Record<string, unknown>>();

    return res.results.map((r) => ({
      autolistId: String(r.autolist_id),
      userId: Number(r.user_id),
      blogId: Number(r.blog_id),
      nextRunAt: String(r.next_run_at)
    }));
  }

  async listExpiredPlanUserIds(nowIso: string, onlyUserId?: number): Promise<number[]> {
    await this.ensureReady();
    const res =
      typeof onlyUserId === 'number'
        ? await this.db
            .prepare('SELECT user_id FROM user_plan_expiries WHERE user_id = ? AND expires_at <= ?')
            .bind(onlyUserId, nowIso)
            .all<{ user_id: number }>()
        : await this.db
            .prepare('SELECT user_id FROM user_plan_expiries WHERE expires_at <= ? LIMIT 100')
            .bind(nowIso)
            .all<{ user_id: number }>();
    return res.results.map((r) => Number(r.user_id));
  }

  async claimWebhookEvent(
    eventKey: string,
    network: NetworkKey,
    blogId: number,
    staleSeconds = 60
  ): Promise<boolean> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();

    const results = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM processed_webhook_events
           WHERE event_key = ?
             AND received_at <= ?
             AND NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)`
        )
        .bind(eventKey, staleIso, eventKey),
      this.db
        .prepare(
          `INSERT INTO processed_webhook_events (event_key, network, blog_id, received_at)
           SELECT ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)
           ON CONFLICT(event_key) DO NOTHING
           RETURNING event_key`
        )
        .bind(eventKey, network, blogId, nowIso, eventKey)
    ]);

    const insertRes = results[1] as { results?: Array<{ event_key?: string }> } | undefined;
    return Boolean(insertRes?.results?.[0]?.event_key);
  }

  async completeWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO webhook_event_completions (event_key, completed_at)
         VALUES (?, ?)`
      )
      .bind(eventKey, nowIso)
      .run();
  }

  async releaseWebhookEvent(eventKey: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `DELETE FROM processed_webhook_events
         WHERE event_key = ?
           AND NOT EXISTS (SELECT 1 FROM webhook_event_completions WHERE event_key = ?)`
      )
      .bind(eventKey, eventKey)
      .run();
  }

  private flowAuxSchemaReady = false;

  private async ensureFlowAuxTables(): Promise<void> {
    if (this.flowAuxSchemaReady) return;
    // The migration batch is atomic. Avoid rescanning every workspace on cold starts.
    const installed = await this.db.prepare(
      "SELECT 1 AS ready FROM sqlite_master WHERE type = 'index' AND name = 'idx_flow_prompt_order'"
    ).first<{ ready: number }>();
    if (installed?.ready) {
      this.flowAuxSchemaReady = true;
      return;
    }
    await this.db.batch([
      this.db.prepare(
        `CREATE TABLE IF NOT EXISTS flow_delivery_extensions (
           delivery_key TEXT PRIMARY KEY,
           structured_json TEXT,
           dedupe_key TEXT,
           cooldown_minutes INTEGER NOT NULL DEFAULT 0,
           flow_revision TEXT,
           step_kind TEXT,
           post_id TEXT,
           delivered_text TEXT,
           created_at TEXT NOT NULL
         )`
      ),
      this.db.prepare(
        `CREATE TABLE IF NOT EXISTS flow_dedupe_records (
           flow_id TEXT NOT NULL,
           dedupe_key TEXT NOT NULL,
           delivery_key TEXT NOT NULL,
           state TEXT NOT NULL,
           cooldown_minutes INTEGER NOT NULL DEFAULT 0,
           reserved_at TEXT NOT NULL,
           sent_at TEXT,
           expires_at TEXT,
           PRIMARY KEY (flow_id, dedupe_key)
         )`
      ),
      this.db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_flow_dedupe_delivery ON flow_dedupe_records(delivery_key)`
      ),
      this.db.prepare(
        `CREATE TABLE IF NOT EXISTS flow_contact_states (
           blog_id INTEGER NOT NULL,
           network TEXT NOT NULL,
           sender_id TEXT NOT NULL,
           flow_id TEXT NOT NULL,
           stage TEXT NOT NULL,
           flow_revision TEXT NOT NULL,
           post_id TEXT,
           fallback_keyword TEXT,
           updated_at TEXT NOT NULL,
           expires_at TEXT NOT NULL,
           PRIMARY KEY (blog_id, network, sender_id, flow_id)
         )`
      ),
      this.db.prepare(`CREATE INDEX IF NOT EXISTS idx_flow_sender
        ON pending_flow_deliveries(blog_id, network, sender_id, updated_at)`),
      // Keep ownership after retention drops the queue row. Older builds still
      // delete brands_index during erasure, even though they ignore flow tables.
      this.db.prepare(`CREATE TABLE IF NOT EXISTS flow_brand_owners (
        flow_id TEXT PRIMARY KEY, blog_id INTEGER NOT NULL
      )`),
      this.db.prepare(`INSERT OR IGNORE INTO flow_brand_owners
        SELECT DISTINCT flow_id, blog_id FROM pending_flow_deliveries`),
      this.db.prepare(`INSERT OR IGNORE INTO flow_brand_owners
        SELECT json_extract(f.value, '$.id'), json_extract(f.value, '$.blogId')
        FROM users u, json_each(u.workspace_json, '$.flows') f
        WHERE EXISTS (SELECT 1 FROM flow_dedupe_records WHERE flow_id = json_extract(f.value, '$.id'))`),
      this.db.prepare(`CREATE TRIGGER IF NOT EXISTS flow_remember_owner AFTER INSERT ON pending_flow_deliveries
        BEGIN INSERT OR IGNORE INTO flow_brand_owners VALUES (NEW.flow_id, NEW.blog_id); END`),
      this.db.prepare(`CREATE TRIGGER IF NOT EXISTS flow_erase_brand AFTER DELETE ON brands_index
        BEGIN
          DELETE FROM flow_contact_states WHERE blog_id = OLD.blog_id;
          DELETE FROM flow_dedupe_records WHERE flow_id IN
            (SELECT flow_id FROM flow_brand_owners WHERE blog_id = OLD.blog_id);
          DELETE FROM flow_brand_owners WHERE blog_id = OLD.blog_id;
        END`),
      this.db.prepare(`CREATE TRIGGER IF NOT EXISTS flow_erase_extension AFTER DELETE ON pending_flow_deliveries
        BEGIN DELETE FROM flow_delivery_extensions WHERE delivery_key = OLD.delivery_key; END`),
      // A rollback worker cannot interpret structured rows or commit their transitions.
      this.db.prepare(`CREATE TRIGGER IF NOT EXISTS flow_require_capable_worker
        BEFORE UPDATE OF status ON pending_flow_deliveries
        WHEN NEW.status = 'SENDING' AND OLD.status IN ('PENDING','FAILED')
          AND COALESCE(NEW.claimed_at, '') NOT GLOB '*:flow2_*'
          AND EXISTS (SELECT 1 FROM flow_delivery_extensions WHERE delivery_key = NEW.delivery_key AND flow_revision IS NOT NULL)
        BEGIN SELECT RAISE(IGNORE); END`),
      this.db.prepare(`CREATE TRIGGER IF NOT EXISTS flow_hold_cooldown
        AFTER UPDATE OF status ON pending_flow_deliveries WHEN NEW.status = 'AMBIGUOUS'
        BEGIN
          UPDATE flow_dedupe_records SET state = 'AMBIGUOUS',
            expires_at = CASE WHEN cooldown_minutes > 0 THEN
              strftime('%Y-%m-%dT%H:%M:%fZ', NEW.updated_at, '+' || cooldown_minutes || ' minutes') END
          WHERE delivery_key = NEW.delivery_key AND state = 'PENDING';
        END`),
      // A pre-upgrade text-only worker may already have acknowledged an opening.
      // Restore only an unexpired, latest prompt with a stranded reservation.
      this.db.prepare(`INSERT OR IGNORE INTO flow_contact_states (
        blog_id, network, sender_id, flow_id, stage, flow_revision, post_id, fallback_keyword, updated_at, expires_at
      ) SELECT p.blog_id, p.network, p.sender_id, p.flow_id,
          CASE WHEN e.step_kind = 'opening' THEN 'awaiting_opening_reply' ELSE 'awaiting_follow_confirm' END,
          e.flow_revision, e.post_id,
          CASE e.step_kind WHEN 'opening' THEN 'SEND' WHEN 'follow_verify' THEN 'VERIFY' ELSE 'DONE' END,
          p.created_at, strftime('%Y-%m-%dT%H:%M:%fZ', p.updated_at, '+1 day')
        FROM pending_flow_deliveries p JOIN flow_delivery_extensions e USING(delivery_key)
        JOIN flow_dedupe_records d USING(delivery_key)
        WHERE p.status = 'SENT' AND d.state = 'PENDING' AND p.sender_id IS NOT NULL
          AND e.flow_revision IS NOT NULL AND e.step_kind IN ('opening','follow_gate','follow_verify')
          AND p.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
          AND NOT EXISTS (SELECT 1 FROM pending_flow_deliveries newer
            WHERE newer.blog_id = p.blog_id AND newer.network = p.network AND newer.sender_id = p.sender_id
              AND newer.flow_id = p.flow_id AND newer.status = 'SENT' AND newer.created_at > p.created_at)`),
      // Also repair prompts restored by an earlier migration. A tokenless payload
      // ends in the revision itself, so require the revision AND a separate suffix.
      this.db.prepare(`UPDATE flow_contact_states AS c
        SET fallback_keyword = c.fallback_keyword || ' ' || substr(e.payload, -12)
        FROM pending_flow_deliveries p JOIN (
          SELECT delivery_key, CASE WHEN json_valid(structured_json)
            THEN json_extract(structured_json, '$.quickReplies[0].payload') END AS payload
          FROM flow_delivery_extensions
        ) e USING(delivery_key)
        WHERE p.status = 'SENT' AND c.blog_id = p.blog_id AND c.network = p.network
          AND c.sender_id = p.sender_id AND c.flow_id = p.flow_id AND c.updated_at = p.created_at
          AND c.fallback_keyword IN ('SEND', 'DONE', 'VERIFY')
          AND substr(e.payload, 1, length(e.payload) - 12) = 'voution_flow:' || c.flow_id ||
            CASE c.stage WHEN 'awaiting_opening_reply' THEN ':unlock:' ELSE ':check_follow:' END ||
            c.flow_revision || ':'
          AND substr(e.payload, -12) NOT GLOB '*[^0-9a-f]*'`),
      this.db.prepare(`CREATE INDEX IF NOT EXISTS idx_flow_prompt_order
        ON pending_flow_deliveries(blog_id, network, sender_id, created_at)`),
      // Repair reservations stranded by previous workers, without retrying the send.
      this.db.prepare(`UPDATE flow_dedupe_records AS d SET state = p.status,
        sent_at = CASE WHEN p.status = 'SENT' THEN p.updated_at END,
        expires_at = CASE WHEN d.cooldown_minutes > 0 THEN
          strftime('%Y-%m-%dT%H:%M:%fZ', p.updated_at, '+' || d.cooldown_minutes || ' minutes') END
        FROM pending_flow_deliveries p WHERE d.delivery_key = p.delivery_key
          AND p.status IN ('SENT','AMBIGUOUS') AND d.state <> 'SENT' AND d.expires_at IS NULL`)
    ]);
    this.flowAuxSchemaReady = true;
  }

  async enqueueFlowDeliveries(rows: PendingFlowDeliveryRow[]): Promise<number> {
    const res = await this.enqueueFlowDeliveriesAtomic(rows);
    return res.enqueuedKeys.length;
  }

  async enqueueFlowDeliveriesAtomic(
    rows: PendingFlowDeliveryRow[], options?: { requireLiveBrand: boolean }
  ): Promise<{ enqueuedKeys: string[]; skippedDedupeKeys: string[] }> {
    await this.ensureReady();
    if (rows.length === 0) return { enqueuedKeys: [], skippedDedupeKeys: [] };
    await this.ensureFlowAuxTables();
    const fallbackIso = new Date().toISOString();
    const enqueuedKeys: string[] = [];
    const skippedDedupeKeys: string[] = [];

    // Evaluate ownership inside the same transaction as reservation and enqueue.
    const liveBrand = `EXISTS (SELECT 1 FROM brands_index b JOIN users u ON u.user_id = b.user_id
      WHERE b.user_id = ? AND b.blog_id = ? AND u.status = 'ACTIVE')`;
    for (const r of rows) {
      const guard = options?.requireLiveBrand ? liveBrand : '1';
      const owner = options?.requireLiveBrand ? [r.userId, r.blogId] : [];
      const createdAt = r.createdAt || fallbackIso;
      const updatedAt = r.updatedAt || fallbackIso;
      const nextRetryAt = r.nextRetryAt || fallbackIso;
      const cooldownMinutes =
        typeof r.cooldownMinutes === 'number' && Number.isFinite(r.cooldownMinutes)
          ? Math.max(0, Math.round(r.cooldownMinutes))
          : 0;
      const structuredJson = r.structuredPayload ? JSON.stringify(r.structuredPayload) : null;

      if (r.dedupeKey) {
        const continuation = r.dedupeKey.startsWith('step:');
        const batchRes = await this.db.batch([
          this.db.prepare(
            `DELETE FROM flow_dedupe_records
             WHERE flow_id = ? AND dedupe_key = ? AND state IN ('SENT','AMBIGUOUS')
               AND NOT EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)
               AND (expires_at <= ? OR (state = 'SENT' AND ? = 0 AND EXISTS (
                 SELECT 1 FROM flow_contact_states
                 WHERE blog_id = ? AND network = ? AND sender_id = ? AND flow_id = ?
                   AND stage <> 'completed' AND post_id IS ? AND flow_revision <> ? AND expires_at > ?
               )))`
          ).bind(r.flowId, r.dedupeKey, r.deliveryKey, createdAt, Number(continuation),
            r.blogId, r.network, r.senderId, r.flowId, r.postId ?? null, r.flowRevision ?? null, createdAt),
          this.db.prepare(
            `INSERT OR IGNORE INTO flow_dedupe_records (
               flow_id, dedupe_key, delivery_key, state, cooldown_minutes, reserved_at, sent_at, expires_at
             )
             SELECT ?, ?, ?, 'PENDING', ?, ?, NULL, NULL
             WHERE ${guard} AND NOT EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)
               AND (? = 0 OR EXISTS (
                 SELECT 1 FROM flow_contact_states
                 WHERE blog_id = ? AND network = ? AND sender_id = ? AND flow_id = ?
                   AND stage <> 'completed' AND expires_at > ? AND ${CONTACT_STEP_SQL} = ?
               ))`
          ).bind(r.flowId, r.dedupeKey, r.deliveryKey, continuation ? 1440 : cooldownMinutes, createdAt,
            ...owner, r.deliveryKey, Number(continuation), r.blogId, r.network, r.senderId, r.flowId, createdAt, r.dedupeKey),
          this.db
            .prepare(
              `INSERT OR IGNORE INTO pending_flow_deliveries (
                 delivery_key, user_id, blog_id, thread_id, flow_id, network,
                 sender_id, comment_id, contact_handle, trigger_text, dm_payload,
                 status, attempts, last_error, next_retry_at, claimed_at, created_at, updated_at
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, NULL, ?, NULL, ?, ?
               WHERE ${guard} AND EXISTS (
                 SELECT 1 FROM flow_dedupe_records
                 WHERE flow_id = ? AND dedupe_key = ? AND delivery_key = ?
               )`
            )
            .bind(
              r.deliveryKey,
              r.userId,
              r.blogId,
              r.threadId,
              r.flowId,
              r.network,
              r.senderId,
              r.commentId,
              r.contactHandle,
              r.triggerText,
              r.dmPayload,
              nextRetryAt,
              createdAt,
              updatedAt,
              ...owner,
              r.flowId,
              r.dedupeKey,
              r.deliveryKey
            ),
          this.db
            .prepare(
              `INSERT OR IGNORE INTO flow_delivery_extensions (
                 delivery_key, structured_json, dedupe_key, cooldown_minutes, flow_revision, step_kind, post_id, delivered_text, created_at
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, NULL, ?
               WHERE EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)`
            )
            .bind(
              r.deliveryKey,
              structuredJson,
              r.dedupeKey,
              cooldownMinutes,
              r.flowRevision ?? null,
              r.stepKind ?? null,
              r.postId ?? null,
              createdAt,
              r.deliveryKey
            ),
          this.db
            .prepare(`SELECT delivery_key FROM pending_flow_deliveries WHERE delivery_key = ?`)
            .bind(r.deliveryKey)
        ]);
        const check = batchRes[4] as { results?: Array<{ delivery_key?: string }> } | undefined;
        if (check?.results?.[0]?.delivery_key === r.deliveryKey) {
          enqueuedKeys.push(r.deliveryKey);
        } else {
          skippedDedupeKeys.push(r.deliveryKey);
        }
      } else {
        const batchRes = await this.db.batch([
          this.db
            .prepare(
              `INSERT OR IGNORE INTO pending_flow_deliveries (
                 delivery_key, user_id, blog_id, thread_id, flow_id, network,
                 sender_id, comment_id, contact_handle, trigger_text, dm_payload,
                 status, attempts, last_error, next_retry_at, claimed_at, created_at, updated_at
               ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, NULL, ?, NULL, ?, ? WHERE ${guard}`
            )
            .bind(
              r.deliveryKey,
              r.userId,
              r.blogId,
              r.threadId,
              r.flowId,
              r.network,
              r.senderId,
              r.commentId,
              r.contactHandle,
              r.triggerText,
              r.dmPayload,
              nextRetryAt,
              createdAt,
              updatedAt, ...owner
            ),
          this.db
            .prepare(
              `INSERT OR IGNORE INTO flow_delivery_extensions (
                 delivery_key, structured_json, dedupe_key, cooldown_minutes, flow_revision, step_kind, post_id, delivered_text, created_at
               ) SELECT ?, ?, NULL, 0, ?, ?, ?, NULL, ?
               WHERE EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)`
            )
            .bind(
              r.deliveryKey,
              structuredJson,
              r.flowRevision ?? null,
              r.stepKind ?? null,
              r.postId ?? null,
              createdAt, r.deliveryKey
            ),
          this.db.prepare('SELECT delivery_key FROM pending_flow_deliveries WHERE delivery_key = ?').bind(r.deliveryKey)
        ]);
        const check = batchRes[2] as { results?: Array<{ delivery_key: string }> };
        if (check?.results?.[0]?.delivery_key === r.deliveryKey) enqueuedKeys.push(r.deliveryKey);
        else skippedDedupeKeys.push(r.deliveryKey);
      }
    }

    return { enqueuedKeys, skippedDedupeKeys };
  }

  async listActiveFlowDedupeKeys(flowIds: string[], dedupeKey: string, nowIso: string): Promise<string[]> {
    await this.ensureReady();
    if (flowIds.length === 0 || !dedupeKey) return [];
    await this.ensureFlowAuxTables();
    const out: string[] = [];
    for (const chunk of chunkArray(flowIds, MAX_SQL_IN_PARAMS)) {
      const ph = chunk.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT flow_id FROM flow_dedupe_records
           WHERE dedupe_key = ? AND flow_id IN (${ph})
             AND (state = 'PENDING' OR expires_at IS NULL OR expires_at > ?)`
        )
        .bind(dedupeKey, ...chunk, nowIso)
        .all<{ flow_id: string }>();
      for (const row of res.results) {
        out.push(String(row.flow_id));
      }
    }
    return out;
  }

  async upsertFlowContactState(row: FlowContactStateRow, sourceDeliveryKey: string): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    await this.db
      .prepare(
        `INSERT INTO flow_contact_states (
           blog_id, network, sender_id, flow_id, stage, flow_revision, post_id, fallback_keyword, updated_at, expires_at
         ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)
         ON CONFLICT(blog_id, network, sender_id, flow_id) DO UPDATE SET
           stage = excluded.stage,
           flow_revision = excluded.flow_revision,
           post_id = excluded.post_id,
           fallback_keyword = excluded.fallback_keyword,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at
         WHERE flow_contact_states.updated_at < excluded.updated_at`
      )
      .bind(
        row.blogId,
        row.network,
        row.senderId,
        row.flowId,
        row.stage,
        row.flowRevision,
        row.postId ?? null,
        row.fallbackKeyword ?? null,
        row.updatedAt,
        row.expiresAt, sourceDeliveryKey
      )
      .run();
  }

  async listRecentContactDeliveries(
    blogId: number, network: NetworkKey, senderId: string, since: string
  ): Promise<PendingFlowDeliveryRow[]> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const { results } = await this.db.prepare(`SELECT d.*, e.structured_json AS ext_structured_json,
      e.dedupe_key AS ext_dedupe_key, e.flow_revision AS ext_flow_revision,
      e.step_kind AS ext_step_kind, e.post_id AS ext_post_id
      FROM pending_flow_deliveries d LEFT JOIN flow_delivery_extensions e USING(delivery_key)
      WHERE d.blog_id = ? AND d.network = ? AND d.sender_id = ? AND d.updated_at > ?
        AND d.status IN ('SENDING','AMBIGUOUS','SENT') ORDER BY d.created_at DESC LIMIT 50`)
      .bind(blogId, network, senderId, since).all<Record<string, unknown>>();
    return results.map((row) => this.mapFlowDeliveryRow(row));
  }

  async listFlowContactStates(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    nowIso: string
  ): Promise<FlowContactStateRow[]> {
    await this.ensureReady();
    if (!senderId) return [];
    await this.ensureFlowAuxTables();
    const res = await this.db
      .prepare(
        `SELECT * FROM flow_contact_states
         WHERE blog_id = ? AND network = ? AND sender_id = ? AND stage <> 'completed' AND expires_at > ?`
      )
      .bind(blogId, network, senderId, nowIso)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      blogId: Number(r.blog_id),
      network: String(r.network) as NetworkKey,
      senderId: String(r.sender_id),
      flowId: String(r.flow_id),
      stage: String(r.stage) as FlowContactStateRow['stage'],
      flowRevision: String(r.flow_revision),
      postId: r.post_id ? String(r.post_id) : null,
      fallbackKeyword: r.fallback_keyword ? String(r.fallback_keyword) : null,
      updatedAt: String(r.updated_at),
      expiresAt: String(r.expires_at)
    }));
  }

  async deleteFlowContactState(
    blogId: number,
    network: NetworkKey,
    senderId: string,
    flowId: string
  ): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    await this.db
      .prepare(
        `DELETE FROM flow_contact_states
         WHERE blog_id = ? AND network = ? AND sender_id = ? AND flow_id = ?`
      )
      .bind(blogId, network, senderId, flowId)
      .run();
  }

  async deleteFlowStateForFlow(flowId: string): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    await this.db.batch([
      this.db.prepare('DELETE FROM flow_dedupe_records WHERE flow_id = ?').bind(flowId),
      this.db.prepare('DELETE FROM flow_contact_states WHERE flow_id = ?').bind(flowId)
    ]);
  }

  private mapFlowDeliveryRow(r: Record<string, unknown>): PendingFlowDeliveryRow {
    let structuredPayload: StructuredFlowDmPayload | null = null;
    if (typeof r.ext_structured_json === 'string' && r.ext_structured_json.trim()) {
      try {
        const parsed = JSON.parse(r.ext_structured_json) as StructuredFlowDmPayload;
        if (parsed && parsed.__voutionDm === 1 && typeof parsed.text === 'string') {
          structuredPayload = parsed;
        }
      } catch {
        structuredPayload = null;
      }
    }
    return {
      deliveryKey: String(r.delivery_key),
      userId: Number(r.user_id),
      blogId: Number(r.blog_id),
      threadId: String(r.thread_id),
      flowId: String(r.flow_id),
      network: String(r.network) as NetworkKey,
      senderId: r.sender_id ? String(r.sender_id) : null,
      commentId: r.comment_id ? String(r.comment_id) : null,
      contactHandle: String(r.contact_handle),
      triggerText: String(r.trigger_text),
      dmPayload: String(r.dm_payload),
      structuredPayload,
      dedupeKey: r.ext_dedupe_key ? String(r.ext_dedupe_key) : null,
      cooldownMinutes:
        r.ext_cooldown_minutes !== undefined && r.ext_cooldown_minutes !== null
          ? Number(r.ext_cooldown_minutes)
          : 0,
      flowRevision: r.ext_flow_revision ? String(r.ext_flow_revision) : null,
      stepKind: r.ext_step_kind ? (String(r.ext_step_kind) as FlowDeliveryStepKind) : null,
      postId: r.ext_post_id ? String(r.ext_post_id) : null,
      status: String(r.status) as PendingFlowDeliveryRow['status'],
      attempts: Number(r.attempts ?? 0),
      lastError: r.last_error ? String(r.last_error) : null,
      nextRetryAt: String(r.next_retry_at),
      claimedAt: r.claimed_at ? String(r.claimed_at) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    };
  }

  private async fetchFlowDeliveryExtensionsByKeys(
    deliveryKeys: string[]
  ): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    if (deliveryKeys.length === 0) return out;
    await this.ensureFlowAuxTables();
    for (const keyChunk of chunkArray(deliveryKeys, MAX_SQL_IN_PARAMS)) {
      const ph = keyChunk.map(() => '?').join(', ');
      const res = await this.db
        .prepare(
          `SELECT delivery_key, structured_json, dedupe_key, cooldown_minutes,
                  flow_revision, step_kind, post_id, delivered_text
           FROM flow_delivery_extensions
           WHERE delivery_key IN (${ph})`
        )
        .bind(...keyChunk)
        .all<Record<string, unknown>>();
      for (const row of res.results) {
        out.set(String(row.delivery_key), row);
      }
    }
    return out;
  }

  private mergeDeliveryRowWithExtension(
    base: Record<string, unknown>,
    ext?: Record<string, unknown>
  ): Record<string, unknown> {
    if (!ext) return base;
    return {
      ...base,
      ext_structured_json: ext.structured_json ?? null,
      ext_dedupe_key: ext.dedupe_key ?? null,
      ext_cooldown_minutes: ext.cooldown_minutes ?? null,
      ext_flow_revision: ext.flow_revision ?? null,
      ext_step_kind: ext.step_kind ?? null,
      ext_post_id: ext.post_id ?? null,
      ext_delivered_text: ext.delivered_text ?? null
    };
  }

  async listDueFlowDeliveries(
    nowIso: string,
    options?: { deliveryKeys?: string[]; onlyUserId?: number; limit?: number; staleSeconds?: number }
  ): Promise<PendingFlowDeliveryRow[]> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    const rawRows: Record<string, unknown>[] = [];

    if (options?.deliveryKeys && options.deliveryKeys.length > MAX_SQL_IN_PARAMS) {
      for (const keyChunk of chunkArray(options.deliveryKeys, MAX_SQL_IN_PARAMS)) {
        let chunkSql = `SELECT * FROM pending_flow_deliveries
                        WHERE status IN ('PENDING', 'FAILED') AND next_retry_at <= ?`;
        const chunkBinds: unknown[] = [nowIso];
        if (typeof options?.onlyUserId === 'number') {
          chunkSql += ' AND user_id = ?';
          chunkBinds.push(options.onlyUserId);
        }
        const ph = keyChunk.map(() => '?').join(', ');
        chunkSql += ` AND delivery_key IN (${ph}) ORDER BY next_retry_at ASC, created_at ASC LIMIT ?`;
        chunkBinds.push(...keyChunk, limit);
        const chunkRes = await this.db
          .prepare(chunkSql)
          .bind(...chunkBinds)
          .all<Record<string, unknown>>();
        rawRows.push(...chunkRes.results);
      }
    } else {
      // Only select definitively retryable PENDING/FAILED rows; expired SENDING rows are
      // reconciled via reconcileStaleFlowDeliveries so an in-flight send is never blindly duplicated.
      let sql = `SELECT * FROM pending_flow_deliveries
                 WHERE status IN ('PENDING', 'FAILED') AND next_retry_at <= ?`;
      const binds: unknown[] = [nowIso];

      if (typeof options?.onlyUserId === 'number') {
        sql += ' AND user_id = ?';
        binds.push(options.onlyUserId);
      }
      if (options?.deliveryKeys && options.deliveryKeys.length > 0) {
        const ph = options.deliveryKeys.map(() => '?').join(', ');
        sql += ` AND delivery_key IN (${ph})`;
        binds.push(...options.deliveryKeys);
      }
      sql += ' ORDER BY next_retry_at ASC, created_at ASC LIMIT ?';
      binds.push(limit);

      const res = await this.db
        .prepare(sql)
        .bind(...binds)
        .all<Record<string, unknown>>();
      rawRows.push(...res.results);
    }

    if (rawRows.length === 0) return [];

    const sortedRows = rawRows
      .sort(
        (a, b) =>
          String(a.next_retry_at ?? '').localeCompare(String(b.next_retry_at ?? '')) ||
          String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
      )
      .slice(0, limit);
    const extByKey = await this.fetchFlowDeliveryExtensionsByKeys(
      sortedRows.map((r) => String(r.delivery_key))
    );
    return sortedRows.map((r) =>
      this.mapFlowDeliveryRow(this.mergeDeliveryRowWithExtension(r, extByKey.get(String(r.delivery_key))))
    );
  }

  async claimFlowDelivery(deliveryKey: string, _staleSeconds = 90): Promise<boolean> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    const claimMarker = `${nowIso}:${randomToken('flow2', 4)}`;
    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE pending_flow_deliveries
           SET status = 'SENDING', claimed_at = ?, updated_at = ?
           WHERE delivery_key = ?
             AND status IN ('PENDING', 'FAILED')`
        )
        .bind(claimMarker, nowIso, deliveryKey),
      this.db
        .prepare('SELECT status, claimed_at FROM pending_flow_deliveries WHERE delivery_key = ?')
        .bind(deliveryKey)
    ]);
    const check = results[1] as { results?: Array<{ status?: string; claimed_at?: string }> } | undefined;
    const row = check?.results?.[0];
    return Boolean(row && row.status === 'SENDING' && row.claimed_at === claimMarker);
  }

  async completeFlowDelivery(deliveryKey: string): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE pending_flow_deliveries
         SET status = 'SENT', claimed_at = NULL, last_error = NULL, updated_at = ?
         WHERE delivery_key = ?`
      )
      .bind(nowIso, deliveryKey)
      .run();
  }

  async recordFlowDeliverySent(params: {
    transition?: FlowContactTransition;
    deliveryKey: string;
    providerMessageId?: string;
    deliveryDetail: string;
    deliveredText?: string;
    sentAt: string;
  }): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const dedupeRow = await this.db
      .prepare('SELECT cooldown_minutes FROM flow_dedupe_records WHERE delivery_key = ? LIMIT 1')
      .bind(params.deliveryKey)
      .first<{ cooldown_minutes: number }>();
    const cooldownMin = Number(dedupeRow?.cooldown_minutes ?? 0);
    const sentMs = Date.parse(params.sentAt);
    const confirmedExpiresIso =
      cooldownMin > 0 && Number.isFinite(sentMs)
        ? new Date(sentMs + cooldownMin * 60_000).toISOString()
        : null;
    const transitions = [];
    if (params.transition) {
      const { state, expectedKey, clear } = params.transition;
      const identity = [state.blogId, state.network, state.senderId, state.flowId];
      // Check the exact source step and the receipt inside the same D1 transaction.
      const firstReceipt = `EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)
        AND NOT EXISTS (SELECT 1 FROM flow_delivery_receipts WHERE delivery_key = ?)`;
      if (clear) {
        transitions.push(this.db.prepare(
          `UPDATE flow_contact_states SET stage = 'completed', fallback_keyword = NULL, updated_at = ?, expires_at = ?
           WHERE blog_id = ? AND network = ? AND sender_id = ? AND flow_id = ?
             AND post_id IS ? AND ((? IS NULL AND updated_at < ?) OR ${CONTACT_STEP_SQL} = ?)
             AND ${firstReceipt}`
        ).bind(state.updatedAt, state.expiresAt, ...identity, state.postId, expectedKey, state.updatedAt,
          expectedKey, params.deliveryKey, params.deliveryKey));
      } else {
        transitions.push(this.db.prepare(
          `INSERT INTO flow_contact_states (
             blog_id, network, sender_id, flow_id, stage, flow_revision, post_id, fallback_keyword, updated_at, expires_at
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ${firstReceipt} AND (? IS NULL OR EXISTS (
             SELECT 1 FROM flow_contact_states WHERE blog_id = ? AND network = ? AND sender_id = ?
               AND flow_id = ? AND ${CONTACT_STEP_SQL} = ?
           ))
           ON CONFLICT(blog_id, network, sender_id, flow_id) DO UPDATE SET
             stage = excluded.stage, flow_revision = excluded.flow_revision, post_id = excluded.post_id,
             fallback_keyword = excluded.fallback_keyword, updated_at = excluded.updated_at, expires_at = excluded.expires_at
           WHERE ? IS NOT NULL OR flow_contact_states.updated_at < excluded.updated_at`
        ).bind(...identity, state.stage, state.flowRevision, state.postId, state.fallbackKeyword,
          state.updatedAt, state.expiresAt, params.deliveryKey, params.deliveryKey, expectedKey, ...identity, expectedKey, expectedKey));
      }
    }
    await this.db.batch([
      ...transitions,
      this.db
        .prepare(
          `INSERT INTO flow_delivery_receipts (
             delivery_key, provider_message_id, delivery_detail, inbox_recorded, sent_at
           ) SELECT ?, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM pending_flow_deliveries WHERE delivery_key = ?)
           ON CONFLICT(delivery_key) DO UPDATE SET
             provider_message_id = COALESCE(excluded.provider_message_id, flow_delivery_receipts.provider_message_id),
             delivery_detail = excluded.delivery_detail,
             sent_at = excluded.sent_at`
        )
        .bind(
          params.deliveryKey,
          params.providerMessageId ?? null,
          params.deliveryDetail.slice(0, 500),
          params.sentAt, params.deliveryKey
        ),
      this.db
        .prepare(
          `UPDATE pending_flow_deliveries
           SET status = 'SENT', claimed_at = NULL, last_error = NULL, updated_at = ?
           WHERE delivery_key = ?`
        )
        .bind(params.sentAt, params.deliveryKey),
      this.db
        .prepare(
          `UPDATE flow_delivery_extensions
           SET delivered_text = COALESCE(?, delivered_text)
           WHERE delivery_key = ?`
        )
        .bind(params.deliveredText ?? null, params.deliveryKey),
      this.db
        .prepare(
          `UPDATE flow_dedupe_records
           SET state = 'SENT', sent_at = ?, expires_at = ?
           WHERE delivery_key = ?`
        )
        .bind(params.sentAt, confirmedExpiresIso, params.deliveryKey)
    ]);
  }

  async markFlowDeliveryInboxRecorded(deliveryKey: string): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('UPDATE flow_delivery_receipts SET inbox_recorded = 1 WHERE delivery_key = ?')
      .bind(deliveryKey)
      .run();
  }

  async listUnrecordedFlowReceipts(options?: {
    onlyUserId?: number;
    limit?: number;
  }): Promise<Array<{ delivery: PendingFlowDeliveryRow; receipt: FlowDeliveryReceiptRow }>> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    let sql = `SELECT d.*,
                      r.provider_message_id AS r_provider_message_id,
                      r.delivery_detail AS r_delivery_detail,
                      r.inbox_recorded AS r_inbox_recorded,
                      r.sent_at AS r_sent_at
               FROM flow_delivery_receipts r
               JOIN pending_flow_deliveries d ON d.delivery_key = r.delivery_key
               WHERE r.inbox_recorded = 0`;
    const binds: unknown[] = [];
    if (typeof options?.onlyUserId === 'number') {
      sql += ' AND d.user_id = ?';
      binds.push(options.onlyUserId);
    }
    sql += ' ORDER BY r.sent_at ASC LIMIT ?';
    binds.push(limit);

    const res = await this.db
      .prepare(sql)
      .bind(...binds)
      .all<Record<string, unknown>>();
    if (res.results.length === 0) return [];

    const extByKey = await this.fetchFlowDeliveryExtensionsByKeys(
      res.results.map((r) => String(r.delivery_key))
    );
    return res.results.map((r) => {
      const merged = this.mergeDeliveryRowWithExtension(r, extByKey.get(String(r.delivery_key)));
      return {
        delivery: this.mapFlowDeliveryRow(merged),
        receipt: {
          deliveryKey: String(r.delivery_key),
          providerMessageId: r.r_provider_message_id ? String(r.r_provider_message_id) : null,
          deliveryDetail: String(r.r_delivery_detail ?? ''),
          deliveredText: merged.ext_delivered_text ? String(merged.ext_delivered_text) : null,
          inboxRecorded: Boolean(r.r_inbox_recorded),
          sentAt: String(r.r_sent_at)
        }
      };
    });
  }

  async reconcileStaleFlowDeliveries(
    staleIso: string,
    options?: { onlyUserId?: number; limit?: number }
  ): Promise<{ markedAmbiguous: PendingFlowDeliveryRow[]; recoveredSent: number }> {
    await this.ensureReady();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 30));
    let sql = `SELECT d.*, r.delivery_key AS receipt_key
               FROM pending_flow_deliveries d
               LEFT JOIN flow_delivery_receipts r ON r.delivery_key = d.delivery_key
               WHERE d.status = 'SENDING' AND d.claimed_at IS NOT NULL AND d.claimed_at <= ?`;
    const binds: unknown[] = [staleIso];
    if (typeof options?.onlyUserId === 'number') {
      sql += ' AND d.user_id = ?';
      binds.push(options.onlyUserId);
    }
    sql += ' ORDER BY d.claimed_at ASC LIMIT ?';
    binds.push(limit);

    const res = await this.db
      .prepare(sql)
      .bind(...binds)
      .all<Record<string, unknown>>();
    if (res.results.length === 0) {
      return { markedAmbiguous: [], recoveredSent: 0 };
    }

    await this.ensureFlowAuxTables();
    const nowIso = new Date().toISOString();
    const ambiguousReason =
      'Previous outbound send expired in-flight before confirmation; held in AMBIGUOUS state for reconciliation instead of resending.';
    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
    const markedAmbiguous: PendingFlowDeliveryRow[] = [];
    let recoveredSent = 0;

    for (const row of res.results) {
      const mapped = this.mapFlowDeliveryRow(row);
      if (row.receipt_key) {
        stmts.push(
          this.db
            .prepare(
              `UPDATE pending_flow_deliveries
               SET status = 'SENT', claimed_at = NULL, last_error = NULL, updated_at = ?
               WHERE delivery_key = ? AND status = 'SENDING'`
            )
            .bind(nowIso, mapped.deliveryKey)
        );
        recoveredSent += 1;
      } else {
        stmts.push(
          this.db
            .prepare(
              `UPDATE pending_flow_deliveries
               SET status = 'AMBIGUOUS', claimed_at = NULL, last_error = ?, updated_at = ?
               WHERE delivery_key = ? AND status = 'SENDING'`
            )
            .bind(ambiguousReason, nowIso, mapped.deliveryKey)
        );
        markedAmbiguous.push({
          ...mapped,
          status: 'AMBIGUOUS',
          claimedAt: null,
          lastError: ambiguousReason,
          updatedAt: nowIso
        });
      }
    }

    for (let i = 0; i < stmts.length; i += 100) {
      await this.db.batch(stmts.slice(i, i + 100));
    }
    return { markedAmbiguous, recoveredSent };
  }

  async getFlowDeliveryReceipt(deliveryKey: string): Promise<FlowDeliveryReceiptRow | null> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const receipt = await this.db.prepare(`SELECT r.delivery_key AS deliveryKey,
      r.provider_message_id AS providerMessageId, r.delivery_detail AS deliveryDetail,
      r.inbox_recorded AS inboxRecorded, r.sent_at AS sentAt, e.delivered_text AS deliveredText
      FROM flow_delivery_receipts r LEFT JOIN flow_delivery_extensions e USING(delivery_key)
      WHERE r.delivery_key = ?`).bind(deliveryKey).first<FlowDeliveryReceiptRow>();
    return receipt ? { ...receipt, inboxRecorded: Boolean(receipt.inboxRecorded) } : null;
  }

  async markFlowDeliveryAmbiguous(deliveryKey: string, reason: string): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const nowIso = new Date().toISOString();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE pending_flow_deliveries
           SET status = 'AMBIGUOUS', claimed_at = NULL, last_error = ?, updated_at = ?
           WHERE delivery_key = ? AND status != 'SENT'`
        )
        .bind(reason.slice(0, 500), nowIso, deliveryKey),
      this.db
        .prepare(
          `UPDATE flow_dedupe_records
           SET state = 'AMBIGUOUS'
           WHERE delivery_key = ? AND state != 'SENT'`
        )
        .bind(deliveryKey)
    ]);
  }

  async cancelFlowDelivery(deliveryKey: string, reason: string): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const nowIso = new Date().toISOString();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE pending_flow_deliveries
           SET status = 'CANCELLED', claimed_at = NULL, last_error = ?, updated_at = ?
           WHERE delivery_key = ? AND status NOT IN ('SENT', 'CANCELLED')`
        )
        .bind(reason.slice(0, 500), nowIso, deliveryKey),
      this.db
        .prepare(
          `DELETE FROM flow_dedupe_records
           WHERE delivery_key = ? AND state = 'PENDING'`
        )
        .bind(deliveryKey)
    ]);
  }

  async cancelPendingFlowDeliveries(filter: {
    userId: number;
    blogId?: number;
    flowId?: string;
    reason: string;
  }): Promise<number> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const nowIso = new Date().toISOString();
    let countSql = `SELECT COUNT(*) AS cnt FROM pending_flow_deliveries
                    WHERE user_id = ? AND status IN ('PENDING', 'FAILED')`;
    let updateSql = `UPDATE pending_flow_deliveries
                     SET status = 'CANCELLED', claimed_at = NULL, last_error = ?, updated_at = ?
                     WHERE user_id = ? AND status IN ('PENDING', 'FAILED')`;
    let dedupeSubSql = `SELECT delivery_key FROM pending_flow_deliveries
                        WHERE user_id = ? AND status IN ('PENDING', 'FAILED')`;
    const countBinds: unknown[] = [filter.userId];
    const updateBinds: unknown[] = [filter.reason.slice(0, 500), nowIso, filter.userId];
    const dedupeBinds: unknown[] = [filter.userId];

    if (typeof filter.blogId === 'number') {
      countSql += ' AND blog_id = ?';
      updateSql += ' AND blog_id = ?';
      dedupeSubSql += ' AND blog_id = ?';
      countBinds.push(filter.blogId);
      updateBinds.push(filter.blogId);
      dedupeBinds.push(filter.blogId);
    }
    if (filter.flowId) {
      countSql += ' AND flow_id = ?';
      updateSql += ' AND flow_id = ?';
      dedupeSubSql += ' AND flow_id = ?';
      countBinds.push(filter.flowId);
      updateBinds.push(filter.flowId);
      dedupeBinds.push(filter.flowId);
    }

    const res = await this.db.batch([
      this.db.prepare(countSql).bind(...countBinds),
      this.db
        .prepare(`DELETE FROM flow_dedupe_records WHERE state = 'PENDING' AND delivery_key IN (${dedupeSubSql})`)
        .bind(...dedupeBinds),
      this.db.prepare(updateSql).bind(...updateBinds)
    ]);
    const cntRow = (res[0] as { results?: Array<{ cnt?: number }> } | undefined)?.results?.[0];
    return Number(cntRow?.cnt ?? 0);
  }

  async failFlowDelivery(
    deliveryKey: string,
    error: string,
    nextRetryAt: string,
    exhausted: boolean,
    releaseDedupe = false
  ): Promise<void> {
    await this.ensureReady();
    await this.ensureFlowAuxTables();
    const nowIso = new Date().toISOString();
    const stmts = [
      this.db
        .prepare(
          `UPDATE pending_flow_deliveries
           SET status = ?, attempts = attempts + 1, last_error = ?, next_retry_at = ?, claimed_at = NULL, updated_at = ?
           WHERE delivery_key = ? AND status NOT IN ('SENT', 'CANCELLED', 'AMBIGUOUS')`
        )
        .bind(exhausted ? 'EXHAUSTED' : 'FAILED', error.slice(0, 500), nextRetryAt, nowIso, deliveryKey)
    ];
    if (exhausted || releaseDedupe) {
      stmts.push(
        this.db
          .prepare(`DELETE FROM flow_dedupe_records WHERE delivery_key = ? AND state = 'PENDING'`)
          .bind(deliveryKey)
      );
    }
    await this.db.batch(stmts);
  }

  async grantBrandMemberships(rows: BrandMembershipRow[]): Promise<void> {
    await this.ensureReady();
    if (rows.length === 0) return;
    await this.db.batch(
      rows.map((r) =>
        this.db
          .prepare(
            `INSERT INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, blog_id) DO UPDATE SET
               owner_user_id = excluded.owner_user_id,
               role = excluded.role`
          )
          .bind(r.userId, r.ownerUserId, r.blogId, r.role, r.createdAt)
      )
    );
  }

  async grantBrandMembershipsAndMarkAccepted(
    token: string,
    rows: BrandMembershipRow[]
  ): Promise<boolean> {
    await this.ensureReady();
    const hashed = await hashStoredToken(token);
    const stmts: ReturnType<D1DatabaseLike['prepare']>[] = [];
    for (const r of rows) {
      stmts.push(
        this.db
          .prepare(
            `INSERT INTO brand_memberships (user_id, owner_user_id, blog_id, role, created_at)
             SELECT ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM invitations WHERE (token = ? OR token = ?) AND status = 'ACCEPTING')
             ON CONFLICT(user_id, blog_id) DO UPDATE SET
               owner_user_id = excluded.owner_user_id,
               role = excluded.role`
          )
          .bind(r.userId, r.ownerUserId, r.blogId, r.role, r.createdAt, hashed, token)
      );
    }
    stmts.push(
      this.db
        .prepare("UPDATE invitations SET status = 'ACCEPTED' WHERE (token = ? OR token = ?) AND status = 'ACCEPTING'")
        .bind(hashed, token),
      this.db.prepare('SELECT status FROM invitations WHERE token = ? OR token = ?').bind(hashed, token)
    );
    const results = await this.db.batch(stmts);
    const verifyRes = results[results.length - 1] as { results?: Array<{ status?: string }> } | undefined;
    return String(verifyRes?.results?.[0]?.status || '') === 'ACCEPTED';
  }

  async listBrandMembershipsForUser(userId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT user_id, owner_user_id, blog_id, role, created_at
         FROM brand_memberships
         WHERE user_id = ?
         ORDER BY created_at ASC`
      )
      .bind(userId)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      userId: Number(r.user_id),
      ownerUserId: Number(r.owner_user_id),
      blogId: Number(r.blog_id),
      role: String(r.role) as TeamMember['role'],
      createdAt: String(r.created_at)
    }));
  }

  async listBrandMembershipsByOwner(ownerUserId: number): Promise<BrandMembershipRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT user_id, owner_user_id, blog_id, role, created_at
         FROM brand_memberships
         WHERE owner_user_id = ?
         ORDER BY created_at ASC`
      )
      .bind(ownerUserId)
      .all<Record<string, unknown>>();
    return res.results.map((r) => ({
      userId: Number(r.user_id),
      ownerUserId: Number(r.owner_user_id),
      blogId: Number(r.blog_id),
      role: String(r.role) as TeamMember['role'],
      createdAt: String(r.created_at)
    }));
  }

  async getBrandMembership(userId: number, blogId: number): Promise<BrandMembershipRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare(
        `SELECT user_id, owner_user_id, blog_id, role, created_at
         FROM brand_memberships
         WHERE user_id = ? AND blog_id = ?`
      )
      .bind(userId, blogId)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      userId: Number(row.user_id),
      ownerUserId: Number(row.owner_user_id),
      blogId: Number(row.blog_id),
      role: String(row.role) as TeamMember['role'],
      createdAt: String(row.created_at)
    };
  }

  async revokeBrandMembership(userId: number, blogId: number): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('DELETE FROM brand_memberships WHERE user_id = ? AND blog_id = ?')
      .bind(userId, blogId)
      .run();
  }

  async revokeBrandMembershipsByOwnerAndUser(ownerUserId: number, userId: number): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare('DELETE FROM brand_memberships WHERE owner_user_id = ? AND user_id = ?')
      .bind(ownerUserId, userId)
      .run();
  }

  private mediaHoldsSchemaReady = false;

  private async ensureMediaHoldsTable(): Promise<void> {
    if (this.mediaHoldsSchemaReady) return;
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS media_holds (
      id TEXT PRIMARY KEY, user_id INTEGER, bytes INTEGER, expires INTEGER)`).run();
    this.mediaHoldsSchemaReady = true;
  }

  async reserveMediaBytes(id: string, userId: number, size: number, expires: number): Promise<boolean> {
    await this.ensureReady();
    await this.ensureMediaHoldsTable();
    const result = await this.db.batch([
      this.db.prepare('DELETE FROM media_holds WHERE expires <= ?').bind(Date.now()),
      this.db.prepare(`INSERT INTO media_holds SELECT ?, ?, ?, ?
        WHERE (SELECT COALESCE(SUM(size_bytes),0) FROM media_assets WHERE user_id = ?)
          + (SELECT COALESCE(SUM(bytes),0) FROM media_holds h WHERE user_id = ?
             AND NOT EXISTS (SELECT 1 FROM media_assets a WHERE a.id = h.id)) + ? <= ?
        RETURNING id`).bind(id, userId, size, expires, userId, userId, size, 5 * 1024 ** 3)
    ]);
    return Boolean((result[1] as { results?: unknown[] }).results?.length);
  }

  async releaseMediaHold(id: string): Promise<void> {
    await this.ensureReady();
    await this.ensureMediaHoldsTable();
    await this.db.prepare('DELETE FROM media_holds WHERE id = ?').bind(id).run();
  }

  async saveMediaAsset(row: MediaAssetRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO media_assets (
          id, user_id, blog_id, r2_key, mime_type, size_bytes, filename, data_base64, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.id,
        row.userId,
        row.blogId,
        row.r2Key,
        row.mimeType,
        row.sizeBytes,
        row.filename,
        row.dataBase64,
        row.createdAt
      )
      .run();
  }

  async getMediaAsset(id: string): Promise<MediaAssetRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM media_assets WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: String(row.id),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      r2Key: String(row.r2_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      filename: String(row.filename),
      dataBase64: row.data_base64 ? String(row.data_base64) : null,
      createdAt: String(row.created_at)
    };
  }

  async listMediaAssets(blogId: number) {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        'SELECT id, user_id, blog_id, r2_key, mime_type, size_bytes, filename, created_at FROM media_assets WHERE blog_id = ? ORDER BY created_at DESC LIMIT 100'
      )
      .bind(blogId)
      .all<Record<string, unknown>>();
    return res.results.map((row) => ({
      id: String(row.id),
      userId: Number(row.user_id),
      blogId: Number(row.blog_id),
      r2Key: String(row.r2_key),
      mimeType: String(row.mime_type),
      sizeBytes: Number(row.size_bytes),
      filename: String(row.filename),
      createdAt: String(row.created_at)
    }));
  }

  async savePaymentOrder(row: PaymentOrderRow): Promise<void> {
    await this.ensureReady();
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO payment_orders (
          order_id, user_id, plan, amount_idr, amount_usd, provider, provider_ref, checkout_url, status, coupon_code, created_at, paid_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.orderId,
        row.userId,
        row.plan,
        row.amountIdr,
        row.amountUsd,
        row.provider,
        row.providerRef,
        row.checkoutUrl,
        row.status,
        row.couponCode,
        row.createdAt,
        row.paidAt
      )
      .run();
  }

  async getPaymentOrder(orderId: string): Promise<PaymentOrderRow | null> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT * FROM payment_orders WHERE order_id = ?')
      .bind(orderId)
      .first<Record<string, unknown>>();
    return row ? mapPaymentRow(row) : null;
  }

  async listUserPaymentOrders(userId: number): Promise<PaymentOrderRow[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare('SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .bind(userId)
      .all<Record<string, unknown>>();
    return res.results.map(mapPaymentRow);
  }

  async claimPaymentOrderFulfillment(
    orderId: string,
    staleSeconds = 60,
    explicitClaimToken?: string
  ): Promise<'claimed' | 'already_paid' | 'already_reversed' | 'in_progress' | 'not_found'> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleSeconds * 1000).toISOString();
    const claimToken = explicitClaimToken?.trim() || randomToken('clm', 10);

    const results = await this.db.batch([
      this.db
        .prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ? AND claimed_at <= ?')
        .bind(orderId, staleIso),
      this.db
        .prepare(
          `INSERT OR IGNORE INTO billing_fulfillment_locks (order_id, claim_token, claimed_at)
           SELECT order_id, ?, ?
           FROM payment_orders
           WHERE order_id = ? AND status NOT IN ('PAID', 'REVERSED')`
        )
        .bind(claimToken, nowIso, orderId),
      this.db.prepare('SELECT status FROM payment_orders WHERE order_id = ?').bind(orderId),
      this.db
        .prepare('SELECT claim_token FROM billing_fulfillment_locks WHERE order_id = ?')
        .bind(orderId)
    ]);

    const orderRes = results[2] as { results?: Array<{ status?: string }> } | undefined;
    const lockRes = results[3] as { results?: Array<{ claim_token?: string }> } | undefined;
    const orderRow = orderRes?.results?.[0];
    if (!orderRow) return 'not_found';
    if (String(orderRow.status) === 'PAID') return 'already_paid';
    if (String(orderRow.status) === 'REVERSED') return 'already_reversed';
    if (String(lockRes?.results?.[0]?.claim_token || '') === claimToken) return 'claimed';
    return 'in_progress';
  }

  async completePaymentOrderFulfillment(
    orderId: string,
    paidAt: string,
    claimToken?: string
  ): Promise<boolean> {
    await this.ensureReady();
    if (claimToken) {
      const guard = `status != 'REVERSED' AND EXISTS (SELECT 1 FROM billing_fulfillment_locks WHERE order_id = ? AND claim_token = ?)`;
      const results = await this.db.batch([
        this.db
          .prepare(
            `UPDATE payment_orders SET status = 'PAID', paid_at = ?
             WHERE order_id = ? AND ${guard}
             RETURNING order_id`
          )
          .bind(paidAt, orderId, orderId, claimToken),
        this.db
          .prepare(
            `INSERT OR IGNORE INTO coupon_redemptions (order_id, coupon_code, user_id, created_at)
             SELECT order_id, coupon_code, user_id, ? FROM payment_orders
             WHERE order_id = ? AND coupon_code IS NOT NULL AND ${guard}`
          )
          .bind(paidAt, orderId, orderId, claimToken),
        this.db
          .prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ? AND claim_token = ?')
          .bind(orderId, claimToken)
      ]);
      const updated = (results[0] as { results?: unknown[] } | undefined)?.results?.length ?? 0;
      return updated > 0;
    }
    const results = await this.db.batch([
      this.db
        .prepare("UPDATE payment_orders SET status = 'PAID', paid_at = ? WHERE order_id = ? AND status != 'REVERSED' RETURNING order_id")
        .bind(paidAt, orderId),
      this.db.prepare(
        `INSERT OR IGNORE INTO coupon_redemptions (order_id, coupon_code, user_id, created_at)
         SELECT order_id, coupon_code, user_id, ? FROM payment_orders
         WHERE order_id = ? AND coupon_code IS NOT NULL AND status != 'REVERSED'`
      ).bind(paidAt, orderId),
      this.db.prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ?').bind(orderId)
    ]);
    const updated = (results[0] as { results?: unknown[] } | undefined)?.results?.length ?? 0;
    return updated > 0;
  }

  async failPendingPaymentOrder(orderId: string, status: 'FAILED' | 'EXPIRED'): Promise<string | null> {
    await this.ensureReady();
    const pending = `order_id = ? AND status = 'PENDING'
      AND NOT EXISTS (SELECT 1 FROM billing_fulfillment_locks WHERE order_id = payment_orders.order_id)`;
    const [, update] = await this.db.batch([
      this.db.prepare(
        `DELETE FROM coupon_redemptions WHERE order_id IN (SELECT order_id FROM payment_orders WHERE ${pending})`
      ).bind(orderId),
      this.db.prepare(
        `UPDATE payment_orders SET status = ? WHERE ${pending} RETURNING coupon_code`
      ).bind(status, orderId)
    ]);
    return (update as { results?: Array<{ coupon_code: string | null }> }).results?.[0]?.coupon_code ?? null;
  }

  async markPaymentOrderReversed(
    orderId: string
  ): Promise<{ couponCode: string | null; previousStatus: PaymentOrderRow['status'] | null }> {
    await this.ensureReady();
    const results = await this.db.batch([
      this.db
        .prepare('SELECT status, coupon_code FROM payment_orders WHERE order_id = ?')
        .bind(orderId),
      this.db
        .prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ?')
        .bind(orderId),
      this.db
        .prepare(
          `DELETE FROM coupon_redemptions
           WHERE order_id = ?
             AND EXISTS (
               SELECT 1 FROM payment_orders
               WHERE order_id = ? AND status != 'PAID' AND paid_at IS NULL
             )`
        )
        .bind(orderId, orderId),
      this.db
        .prepare("UPDATE payment_orders SET status = 'REVERSED' WHERE order_id = ?")
        .bind(orderId)
    ]);
    const prev = (
      results[0] as { results?: Array<{ status?: string; coupon_code?: string | null }> } | undefined
    )?.results?.[0];
    return {
      couponCode: prev?.coupon_code ?? null,
      previousStatus: (prev?.status as PaymentOrderRow['status'] | undefined) ?? null
    };
  }

  async releasePaymentOrderFulfillment(orderId: string, claimToken?: string): Promise<void> {
    await this.ensureReady();
    if (claimToken) {
      await this.db
        .prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ? AND claim_token = ?')
        .bind(orderId, claimToken)
        .run();
      return;
    }
    await this.db.prepare('DELETE FROM billing_fulfillment_locks WHERE order_id = ?').bind(orderId).run();
  }

  async reserveCouponRedemption(params: {
    code: string;
    orderId: string;
    userId: number;
    maxRedemptions: number;
  }): Promise<{ reserved: boolean; count: number }> {
    await this.ensureReady();
    const normalized = params.code.trim().toUpperCase();
    const nowIso = new Date().toISOString();
    const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
    const results = await this.db.batch([
      this.db.prepare(`DELETE FROM coupon_redemptions
        WHERE coupon_code = ? AND created_at <= ?
          AND NOT EXISTS (
            SELECT 1 FROM payment_orders p
            WHERE p.order_id = coupon_redemptions.order_id
              AND (p.status = 'PAID' OR p.paid_at IS NOT NULL)
          )
          AND NOT EXISTS (SELECT 1 FROM billing_fulfillment_locks l WHERE l.order_id = coupon_redemptions.order_id)`)
        .bind(normalized, cutoff),
      this.db
        .prepare(
          `INSERT OR IGNORE INTO coupon_redemptions (order_id, coupon_code, user_id, created_at)
           SELECT ?, ?, ?, ?
           WHERE NOT EXISTS (SELECT 1 FROM coupon_redemptions WHERE coupon_code = ? AND user_id = ?)
             AND (SELECT COUNT(*) FROM coupon_redemptions WHERE coupon_code = ?) < ?`
        )
        .bind(params.orderId, normalized, params.userId, nowIso, normalized, params.userId, normalized, params.maxRedemptions),
      this.db
        .prepare('SELECT order_id FROM coupon_redemptions WHERE order_id = ? AND coupon_code = ? AND user_id = ?')
        .bind(params.orderId, normalized, params.userId),
      this.db
        .prepare('SELECT COUNT(*) AS cnt FROM coupon_redemptions WHERE coupon_code = ?')
        .bind(normalized)
    ]);
    const ownRes = results[2] as { results?: Array<{ order_id?: string }> } | undefined;
    const cntRes = results[3] as { results?: Array<{ cnt?: number }> } | undefined;
    return {
      reserved: Boolean(ownRes?.results?.[0]?.order_id),
      count: Number(cntRes?.results?.[0]?.cnt ?? 0)
    };
  }

  async releaseCouponRedemption(orderId: string): Promise<void> {
    await this.ensureReady();
    await this.db.prepare('DELETE FROM coupon_redemptions WHERE order_id = ?').bind(orderId).run();
  }

  async countCouponRedemptions(code: string): Promise<number> {
    await this.ensureReady();
    const row = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM coupon_redemptions WHERE coupon_code = ?')
      .bind(code.trim().toUpperCase())
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  }

  async recordInvoice(invoice: InvoiceItem): Promise<void> {
    await this.ensureReady();
    const nowIso = new Date().toISOString();
    const orderId =
      invoice.orderId ?? (invoice.id.startsWith('INV-') ? invoice.id.slice(4) : null);
    await this.db
      .prepare(
        `INSERT INTO invoices (
           id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT DO NOTHING`
      )
      .bind(
        invoice.id,
        orderId,
        invoice.userId ?? null,
        invoice.date || nowIso.slice(0, 10),
        invoice.customerEmail,
        invoice.plan,
        invoice.amountUsd,
        invoice.status === 'REFUNDED' ? 'REFUNDED' : 'PAID',
        invoice.createdAt || nowIso
      )
      .run();
  }

  async markInvoiceRefunded(orderId: string, fallbackInvoice?: InvoiceItem): Promise<void> {
    await this.ensureReady();
    if (!orderId) return;
    if (fallbackInvoice) {
      const nowIso = new Date().toISOString();
      const invId = fallbackInvoice.id || `INV-${orderId}`;
      await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO invoices (
               id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'REFUNDED', ?)
             ON CONFLICT(id) DO UPDATE SET status = 'REFUNDED'`
          )
          .bind(
            invId,
            orderId,
            fallbackInvoice.userId ?? null,
            fallbackInvoice.date || nowIso.slice(0, 10),
            fallbackInvoice.customerEmail,
            fallbackInvoice.plan,
            fallbackInvoice.amountUsd,
            fallbackInvoice.createdAt || nowIso
          ),
        this.db
          .prepare("UPDATE invoices SET status = 'REFUNDED' WHERE order_id = ? OR id = ?")
          .bind(orderId, invId)
      ]);
      return;
    }
    await this.db
      .prepare("UPDATE invoices SET status = 'REFUNDED' WHERE order_id = ? OR id = ?")
      .bind(orderId, `INV-${orderId}`)
      .run();
  }

  async listInvoicesPage(options?: { limit?: number; offset?: number }): Promise<{
    items: InvoiceItem[];
    total: number;
  }> {
    await this.ensureReady();
    const safeLimit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const safeOffset = Math.max(0, options?.offset ?? 0);
    const [countRow, res] = await Promise.all([
      this.db.prepare('SELECT COUNT(*) AS cnt FROM invoices').first<{ cnt: number }>(),
      this.db
        .prepare(
          `SELECT id, order_id, user_id, date, customer_email, plan, amount_usd, status, created_at
           FROM invoices
           ORDER BY created_at DESC, rowid DESC
           LIMIT ? OFFSET ?`
        )
        .bind(safeLimit, safeOffset)
        .all<Record<string, unknown>>()
    ]);
    return {
      total: Number(countRow?.cnt ?? 0),
      items: res.results.map((r) => ({
        id: String(r.id),
        orderId: r.order_id ? String(r.order_id) : null,
        userId: r.user_id !== null && r.user_id !== undefined ? Number(r.user_id) : null,
        date: String(r.date),
        customerEmail: String(r.customer_email),
        plan: String(r.plan),
        amountUsd: Number(r.amount_usd),
        status: String(r.status) === 'REFUNDED' ? 'REFUNDED' : 'PAID',
        createdAt: String(r.created_at)
      }))
    };
  }

  async listInvoices(limit = 200): Promise<InvoiceItem[]> {
    const page = await this.listInvoicesPage({ limit, offset: 0 });
    return page.items;
  }

  private async hydrateGlobalMetaFromRawJson(rawJson: string | null): Promise<PlatformGlobalMeta> {
    const meta: PlatformGlobalMeta = rawJson
      ? { ...defaultGlobalMeta(), ...JSON.parse(rawJson) }
      : defaultGlobalMeta();
    if (meta.oauthAppConfig) {
      for (const provider of Object.keys(meta.oauthAppConfig) as OAuthAppProviderKey[]) {
        const pair = meta.oauthAppConfig[provider];
        if (pair?.clientSecret) {
          pair.clientSecret = await decryptAtRest(
            pair.clientSecret,
            this.encryptionKey,
            this.previousEncryptionKeys
          );
        }
      }
    }
    if (meta.aiProviderConfig?.apiKey) {
      meta.aiProviderConfig.apiKey = await decryptAtRest(
        meta.aiProviderConfig.apiKey,
        this.encryptionKey,
        this.previousEncryptionKeys
      );
    }
    // Keep invoices strictly decoupled from settings reads/writes; use listInvoicesPage / recordInvoice.
    meta.invoices = [];
    return meta;
  }

  async getGlobalMeta(): Promise<PlatformGlobalMeta> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    const [row, counterRow, couponCountsRes] = await Promise.all([
      this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>(),
      this.db
        .prepare('SELECT count FROM daily_api_counters WHERE day = ?')
        .bind(today)
        .first<{ count: number }>(),
      this.db
        .prepare('SELECT coupon_code, COUNT(*) AS cnt FROM coupon_redemptions GROUP BY coupon_code')
        .all<{ coupon_code: string; cnt: number }>()
    ]);
    let effectiveJson = row?.value_json ?? null;
    if (!effectiveJson) {
      // Insert defaults ONLY if absent (never overwrite a concurrent commit).
      const defaultPayload = await this.serializeGlobalMetaForStorage(defaultGlobalMeta());
      await this.db
        .prepare("INSERT OR IGNORE INTO platform_meta (key, value_json) VALUES ('global', ?)")
        .bind(defaultPayload)
        .run();
      const afterInit = await this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>();
      effectiveJson = afterInit?.value_json ?? null;
    }
    const meta = await this.hydrateGlobalMetaFromRawJson(effectiveJson);
    const couponMap = new Map<string, number>();
    for (const c of couponCountsRes.results) {
      couponMap.set(String(c.coupon_code).toUpperCase(), Number(c.cnt));
    }
    for (const cpn of meta.coupons) {
      const liveCount = couponMap.get(cpn.code.toUpperCase());
      if (typeof liveCount === 'number' && liveCount > cpn.redemptions) {
        cpn.redemptions = liveCount;
      }
    }

    const prevDate = meta.apiCallsDate;
    meta.apiCallsDate = today;
    meta.apiCallsToday =
      counterRow !== null && counterRow !== undefined
        ? Number(counterRow.count)
        : prevDate === today
          ? Number(meta.apiCallsToday || 0)
          : 0;
    return meta;
  }

  private async serializeGlobalMetaForStorage(meta: PlatformGlobalMeta): Promise<string> {
    const toStore: PlatformGlobalMeta = JSON.parse(JSON.stringify(meta));
    // Never re-insert historical invoices on unrelated settings saves (use repo.recordInvoice directly)
    toStore.invoices = [];
    if (toStore.oauthAppConfig) {
      for (const provider of Object.keys(toStore.oauthAppConfig) as OAuthAppProviderKey[]) {
        const pair = toStore.oauthAppConfig[provider];
        if (pair?.clientSecret) {
          pair.clientSecret = await encryptAtRest(pair.clientSecret, this.encryptionKey, {
            requireKey: this.requireEncryptionKey
          });
        }
      }
    }
    if (toStore.aiProviderConfig?.apiKey) {
      toStore.aiProviderConfig.apiKey = await encryptAtRest(
        toStore.aiProviderConfig.apiKey,
        this.encryptionKey,
        { requireKey: this.requireEncryptionKey }
      );
    }
    return JSON.stringify(toStore);
  }

  async saveGlobalMeta(meta: PlatformGlobalMeta): Promise<void> {
    await this.ensureReady();
    const payload = await this.serializeGlobalMetaForStorage(meta);
    await this.db
      .prepare("INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES ('global', ?)")
      .bind(payload)
      .run();
  }

  async updateGlobalMeta<T>(
    mutator: (meta: PlatformGlobalMeta) => { save: boolean; value: T } | Promise<{ save: boolean; value: T }>
  ): Promise<{ meta: PlatformGlobalMeta; value: T }> {
    await this.ensureReady();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const rawRow = await this.db
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .first<{ value_json: string }>();
      const prevJson = rawRow?.value_json ?? null;
      const meta = await this.hydrateGlobalMetaFromRawJson(prevJson);
      const outcome = await mutator(meta);
      if (!outcome.save) {
        return { meta, value: outcome.value };
      }
      const nextJson = await this.serializeGlobalMetaForStorage(meta);
      if (prevJson === null) {
        const inserted = await this.db
          .prepare("INSERT OR IGNORE INTO platform_meta (key, value_json) VALUES ('global', ?) RETURNING key")
          .bind(nextJson)
          .first<{ key: string }>();
        if (inserted) return { meta, value: outcome.value };
      } else {
        const updated = await this.db
          .prepare("UPDATE platform_meta SET value_json = ? WHERE key = 'global' AND value_json = ? RETURNING key")
          .bind(nextJson, prevJson)
          .first<{ key: string }>();
        if (updated) return { meta, value: outcome.value };
      }
    }
    throw new Error('Global settings were updated concurrently. Please retry.');
  }

  async incrementApiCallCounter(): Promise<number> {
    await this.ensureReady();
    const today = new Date().toISOString().slice(0, 10);
    const row = await this.db
      .prepare(
        `INSERT INTO daily_api_counters (day, count)
         VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET count = daily_api_counters.count + 1
         RETURNING count`
      )
      .bind(today)
      .first<{ count: number }>();
    return Number(row?.count ?? 1);
  }

  async checkRateLimit(
    bucketKey: string,
    maxHits: number,
    windowSeconds: number
  ): Promise<RateLimitResult> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nextResetMs = nowMs + windowSeconds * 1000;
    const row = await this.db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
         RETURNING count, reset_at`
      )
      .bind(bucketKey, nextResetMs, nowMs, nowMs)
      .first<{ count: number; reset_at: number }>();

    const count = Number(row?.count ?? 1);
    const resetAtMs = Number(row?.reset_at ?? nextResetMs);
    return {
      allowed: count <= maxHits,
      remaining: Math.max(0, maxHits - count),
      resetAtMs,
      count
    };
  }

  // Aggregate drop telemetry lives in `rate_limits` as one counter row per brand, UTC day and
  // reason. The row's `reset_at` is its expiry, so the existing prune removes it with the raw
  // event retention; no schema change is needed.
  async recordCollectDrops(blogId: number, day: string, reason: 'ip' | 'key', count: number): Promise<void> {
    if (!(count > 0)) return;
    await this.ensureReady();
    const expiresAtMs = Date.parse(`${day}T00:00:00.000Z`) + COLLECT_DROP_RETENTION_DAYS * 86400000;
    await this.db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, reset_at)
         VALUES (?, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = rate_limits.count + excluded.count`
      )
      .bind(collectDropKey(blogId, day, reason), Math.floor(count), expiresAtMs)
      .run();
  }

  async listCollectDrops(blogId: number, dayFrom: string, dayTo: string): Promise<CollectDropDay[]> {
    await this.ensureReady();
    const res = await this.db
      .prepare(
        `SELECT bucket_key, count FROM rate_limits
         WHERE bucket_key >= ? AND bucket_key <= ?
         ORDER BY bucket_key ASC`
      )
      .bind(`${collectDropPrefix(blogId)}${dayFrom}`, `${collectDropPrefix(blogId)}${dayTo}:~`)
      .all<{ bucket_key: string; count: number }>();
    return foldCollectDrops((res.results ?? []).map((r) => ({ key: String(r.bucket_key), count: Number(r.count ?? 0) })));
  }

  async getRetentionPruneState(): Promise<{ lastPruneAt: string | null; deferredTicks: number }> {
    await this.ensureReady();
    const row = await this.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'retention_prune_v1'")
      .first<{ value_json: string }>();
    if (!row?.value_json) {
      return { lastPruneAt: null, deferredTicks: 0 };
    }
    try {
      const parsed = JSON.parse(row.value_json) as { lastPruneAt?: string | null; deferredTicks?: number };
      return {
        lastPruneAt: typeof parsed.lastPruneAt === 'string' ? parsed.lastPruneAt : null,
        deferredTicks: Math.max(0, Number(parsed.deferredTicks ?? 0))
      };
    } catch {
      return { lastPruneAt: null, deferredTicks: 0 };
    }
  }

  async recordRetentionPruneDeferred(): Promise<void> {
    await this.ensureReady();
    const current = await this.getRetentionPruneState();
    const next = {
      lastPruneAt: current.lastPruneAt,
      deferredTicks: current.deferredTicks + 1
    };
    await this.db
      .prepare("INSERT OR REPLACE INTO platform_meta (key, value_json) VALUES ('retention_prune_v1', ?)")
      .bind(JSON.stringify(next))
      .run();
  }

  async pruneExpiredRecords(webEventRetentionDays = 90): Promise<PruneSummary> {
    await this.ensureReady();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const oauthCutoffIso = new Date(nowMs - 3600 * 1000).toISOString();
    // Website retention removes whole fact buckets only, in a bounded batch from the oldest raw
    // event, and materialises their additive facts in the same atomic batch (see webEventFacts.ts).
    const fullCutoffIso = resolveRetentionWindow(nowMs, webEventRetentionDays, null).cutoffIso;

    const thirtyDaysAgoIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();

    // Count all retention targets in ONE single SQL statement so empty tables do not burn D1 statement budget
    const counts = await this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM sessions WHERE expires_at <= ?) AS s,
           (SELECT COUNT(*) FROM password_resets WHERE used = 1 OR expires_at <= ?) AS pr,
           (SELECT COUNT(*) FROM oauth_states WHERE created_at <= ?) AS oa,
           (SELECT COUNT(*) FROM web_events WHERE created_at < ?) AS we,
           (SELECT COUNT(*) FROM rate_limits WHERE reset_at <= ?) AS rl,
           (SELECT MIN(created_at) FROM web_events) AS oldest,
           (SELECT COUNT(*) FROM invitations WHERE status IN ('ACCEPTED', 'REVOKED') OR created_at <= ?) AS inv,
           (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'
             AND name IN ('flow_contact_states', 'flow_dedupe_records', 'flow_delivery_extensions')) AS flow_tables,
           (SELECT COUNT(*) FROM pending_flow_deliveries p
             WHERE p.status IN ('SENT', 'EXHAUSTED', 'CANCELLED')
               AND p.updated_at <= ?
               AND NOT EXISTS (
                 SELECT 1 FROM flow_delivery_receipts r
                 WHERE r.delivery_key = p.delivery_key AND r.inbox_recorded = 0
               )) AS pfd,
           (SELECT COUNT(*) FROM flow_delivery_receipts WHERE inbox_recorded = 1 AND sent_at <= ?) AS fdr`
      )
      .bind(nowIso, nowIso, oauthCutoffIso, fullCutoffIso, nowMs, thirtyDaysAgoIso, thirtyDaysAgoIso, thirtyDaysAgoIso)
      .first<{
        s: number;
        pr: number;
        oa: number;
        we: number;
        rl: number;
        oldest: string | null;
        inv: number;
        flow_tables: number;
        pfd: number;
        fdr: number;
      }>();
    const retention = resolveRetentionWindow(nowMs, webEventRetentionDays, counts?.oldest ?? null);
    const webCutoffIso = retention.windowEndIso;
    let deletedWebEvents = Number(counts?.we ?? 0);
    if (webCutoffIso < fullCutoffIso) {
      // Backlog larger than one bounded batch (retention was deferred for a long time): this run
      // only handles the oldest batch, so count that batch.
      const batch = await this.db
        .prepare('SELECT COUNT(*) AS we FROM web_events WHERE created_at < ?')
        .bind(webCutoffIso)
        .first<{ we: number }>();
      deletedWebEvents = Number(batch?.we ?? 0);
    }

    const pruneStateJson = JSON.stringify({ lastPruneAt: nowIso, deferredTicks: 0 });
    const pruneBatch = [
      this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowIso),
      this.db.prepare('DELETE FROM password_resets WHERE used = 1 OR expires_at <= ?').bind(nowIso),
      this.db.prepare('DELETE FROM oauth_states WHERE created_at <= ?').bind(oauthCutoffIso),
      this.db
        .prepare(
          `INSERT INTO web_event_facts (blog_id, bucket, impressions, interactions, clicks, finalized_at)
           SELECT blog_id,
                  ${FACT_BUCKET_SQL} AS bucket,
                  COALESCE(SUM(CASE WHEN ${WEB_PAGEVIEW_SQL} THEN 1 ELSE 0 END), 0),
                  COALESCE(SUM(CASE WHEN ${WEB_INTERACTION_SQL} THEN 1 ELSE 0 END), 0),
                  COALESCE(SUM(CASE WHEN ${WEB_CLICK_SQL} THEN 1 ELSE 0 END), 0),
                  ?
           FROM web_events
           WHERE created_at < ? AND ${BRAND_TRAFFIC_SQL}
           GROUP BY blog_id, ${FACT_BUCKET_SQL}
           ON CONFLICT(blog_id, bucket) DO UPDATE SET
             impressions = impressions + excluded.impressions,
             interactions = interactions + excluded.interactions,
             clicks = clicks + excluded.clicks,
             finalized_at = excluded.finalized_at`
        )
        .bind(nowIso, webCutoffIso),
      this.db.prepare('DELETE FROM web_events WHERE created_at < ?').bind(webCutoffIso),

      this.db.prepare('DELETE FROM rate_limits WHERE reset_at <= ?').bind(nowMs),
      this.db
        .prepare('DELETE FROM processed_webhook_events WHERE received_at <= ?')
        .bind(thirtyDaysAgoIso),
      this.db
        .prepare('DELETE FROM webhook_event_completions WHERE completed_at <= ?')
        .bind(thirtyDaysAgoIso),
      this.db
        .prepare(
          "DELETE FROM scheduled_posts WHERE status IN ('PUBLISHED', 'FAILED') AND updated_at <= ?"
        )
        .bind(thirtyDaysAgoIso)
    ];
    if (Number(counts?.inv ?? 0) > 0) {
      pruneBatch.push(
        this.db
          .prepare(
            "DELETE FROM invitation_links WHERE token IN (SELECT token FROM invitations WHERE status IN ('ACCEPTED', 'REVOKED') OR created_at <= ?)"
          )
          .bind(thirtyDaysAgoIso),
        this.db
          .prepare("DELETE FROM invitations WHERE status IN ('ACCEPTED', 'REVOKED') OR created_at <= ?")
          .bind(thirtyDaysAgoIso)
      );
    }
    if (Number(counts?.pfd ?? 0) > 0) {
      pruneBatch.push(
        this.db
          .prepare(
            `DELETE FROM pending_flow_deliveries
             WHERE status IN ('SENT', 'EXHAUSTED', 'CANCELLED')
               AND updated_at <= ?
               AND NOT EXISTS (
                 SELECT 1 FROM flow_delivery_receipts r
                 WHERE r.delivery_key = pending_flow_deliveries.delivery_key AND r.inbox_recorded = 0
               )`
          )
          .bind(thirtyDaysAgoIso)
      );
    }
    // Avoid creating the optional flow tables during cron on installations that do not use them.
    if (counts?.flow_tables === 3) {
      pruneBatch.push(
        this.db.prepare('DELETE FROM flow_contact_states WHERE expires_at <= ?').bind(nowIso),
        this.db.prepare("DELETE FROM flow_dedupe_records WHERE state <> 'PENDING' AND expires_at <= ?").bind(nowIso),
        this.db.prepare(`DELETE FROM flow_delivery_extensions WHERE NOT EXISTS (
          SELECT 1 FROM pending_flow_deliveries p WHERE p.delivery_key = flow_delivery_extensions.delivery_key
        )`)
      );
    }
    if (Number(counts?.fdr ?? 0) > 0) {
      pruneBatch.push(
        this.db
          .prepare('DELETE FROM flow_delivery_receipts WHERE inbox_recorded = 1 AND sent_at <= ?')
          .bind(thirtyDaysAgoIso)
      );
    }
    pruneBatch.push(
      // One statement: the prune state is replaced, the history watermark is written only once.
      this.db
        .prepare(
          `INSERT INTO platform_meta (key, value_json) VALUES ('retention_prune_v1', ?), ('web_event_facts_v1', ?)
           ON CONFLICT(key) DO UPDATE SET value_json =
             CASE WHEN excluded.key = 'retention_prune_v1' THEN excluded.value_json ELSE platform_meta.value_json END`
        )
        .bind(pruneStateJson, JSON.stringify({ retainedFromIso: retention.retainedFromIso }))
    );
    await this.withWebFactsTable(() => this.db.batch(pruneBatch));

    return {
      deletedSessions: Number(counts?.s ?? 0),
      deletedPasswordResets: Number(counts?.pr ?? 0),
      deletedOAuthStates: Number(counts?.oa ?? 0),
      deletedWebEvents,
      deletedRateLimits: Number(counts?.rl ?? 0),
      webEventsFinalizedBefore: retention.windowEndIso,
      webRetentionBacklog: retention.windowEndIso < retention.cutoffIso
    };
  }
}

function mapWebEventRow(r: Record<string, unknown>): WebEventRow {
  return {
    id: String(r.id),
    blogId: Number(r.blog_id),
    visitorId: String(r.visitor_id),
    sessionId: String(r.session_id),
    eventType: String(r.event_type) as WebEventRow['eventType'],
    path: String(r.path),
    eventName: String(r.event_name),
    utmSource: r.utm_source ? String(r.utm_source) : null,
    utmMedium: r.utm_medium ? String(r.utm_medium) : null,
    referrer: r.referrer ? String(r.referrer) : null,
    countryCode: r.country_code ? String(r.country_code) : null,
    countryName: r.country_name ? String(r.country_name) : null,
    createdAt: String(r.created_at)
  };
}

function mapPaymentRow(r: Record<string, unknown>): PaymentOrderRow {
  return {
    orderId: String(r.order_id),
    userId: Number(r.user_id),
    plan: String(r.plan) as PaymentOrderRow['plan'],
    amountIdr: Number(r.amount_idr),
    amountUsd: Number(r.amount_usd),
    provider: String(r.provider) as PaymentOrderRow['provider'],
    providerRef: r.provider_ref ? String(r.provider_ref) : null,
    checkoutUrl: r.checkout_url ? String(r.checkout_url) : null,
    status: String(r.status) as PaymentOrderRow['status'],
    couponCode: r.coupon_code ? String(r.coupon_code) : null,
    createdAt: String(r.created_at),
    paidAt: r.paid_at ? String(r.paid_at) : null
  };
}

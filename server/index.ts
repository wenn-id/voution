import fs from 'node:fs';
import path from 'node:path';
import { buildApp, envFromNodeProcess } from './app.js';
import { runScheduledJobs } from './jobs/scheduler.js';
import { resolveSqliteEncryptionStartup } from './security/crypto.js';
import { D1PlatformRepository } from './storage/d1Repository.js';
import { NodeFilePlatformRepository } from './storage/nodeFileRepository.js';
import { createFileSqliteD1Adapter, type FileSqliteD1Handle } from './storage/sqliteD1Adapter.js';
import type { PlatformRepository } from './types.js';

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';
const SQLITE_DB_PATH = (process.env.SQLITE_DB_PATH || '').trim();
const CRON_INTERVAL_MS = Math.max(60_000, Number(process.env.CRON_INTERVAL_MS || 60_000));
const ENABLE_CRON = process.env.ENABLE_CRON !== 'false';
const SERVE_SPA = process.env.SERVE_SPA !== 'false';

async function start() {
  const env = envFromNodeProcess();
  let sqliteHandle: FileSqliteD1Handle | null = null;
  let repo: PlatformRepository;

  const isProd = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  if (isProd && !env.TURNSTILE_SITE_KEY && !env.TURNSTILE_SECRET_KEY) {
    console.warn(
      '[voution-api] WARNING: TURNSTILE_SITE_KEY/TURNSTILE_SECRET_KEY are not set in production; Turnstile human verification is bypassed.'
    );
  }

  if (SQLITE_DB_PATH) {
    const encStartup = resolveSqliteEncryptionStartup(
      env.APP_ENCRYPTION_KEY,
      process.env.REQUIRE_ENCRYPTION_KEY
    );
    if (encStartup.warning) {
      console.warn(encStartup.warning);
    }
    const previousKeys = (env.APP_ENCRYPTION_KEY_PREVIOUS || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    sqliteHandle = createFileSqliteD1Adapter(SQLITE_DB_PATH);
    repo = new D1PlatformRepository(sqliteHandle.db, {
      encryptionKey: encStartup.encryptionKey,
      previousEncryptionKeys: previousKeys,
      requireEncryptionKey: encStartup.requireEncryptionKey
    });
  } else {
    if (isProd && process.env.ALLOW_PLAINTEXT_LOCAL_FILE_DB !== '1') {
      throw new Error(
        'SQLITE_DB_PATH is required in production (NODE_ENV=production). Refusing to start on plaintext JSON file storage.'
      );
    }
    repo = new NodeFilePlatformRepository();
  }

  const distDir = path.resolve(process.cwd(), process.env.SPA_DIST_DIR || 'dist');
  const serveSpaDistDir = SERVE_SPA && fs.existsSync(path.join(distDir, 'index.html')) ? distDir : undefined;

  const app = await buildApp(repo, env, { serveSpaDistDir });
  await app.listen({ port: PORT, host: HOST });
  console.log(
    `[voution-api] listening at http://${HOST}:${PORT} (driver=${repo.driver}${SQLITE_DB_PATH ? ` path=${SQLITE_DB_PATH}` : ''}${serveSpaDistDir ? ` spa=${serveSpaDistDir}` : ''})`
  );

  let cronTimer: ReturnType<typeof setTimeout> | null = null;
  let shuttingDown = false;

  if (ENABLE_CRON && SQLITE_DB_PATH) {
    const runTick = async () => {
      const startedAt = Date.now();
      let delay = CRON_INTERVAL_MS;
      try {
        const summary = await runScheduledJobs(repo, env, { pruneExpired: true, runtime: 'vps' });
        if (summary.hasDuePostBacklog) delay = 1_000;
        console.log('[voution-api] cron tick completed:', summary.executedAt,
          'published', summary.publishedCount, 'failed', summary.failedCount);
      } catch (err) {
        console.error('[voution-api] cron error:', err);
      } finally {
        if (!shuttingDown) {
          cronTimer = setTimeout(runTick, Math.max(1000, delay - (Date.now() - startedAt)));
          cronTimer.unref();
        }
      }
    };
    cronTimer = setTimeout(runTick, 15_000);
    cronTimer.unref();
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[voution-api] received ${signal}, shutting down cleanly...`);
    if (cronTimer) clearTimeout(cronTimer);
    try {
      await app.close();
    } catch (err) {
      console.error('[voution-api] error closing HTTP server:', err);
    }
    sqliteHandle?.checkpointAndClose();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});

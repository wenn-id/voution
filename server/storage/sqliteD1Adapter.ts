import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';

export interface FileSqliteD1Handle {
  db: D1DatabaseLike;
  sqlite: DatabaseSync;
  dbPath: string;
  checkpointAndClose: () => void;
}

/**
 * Production SQLite WAL adapter implementing `D1DatabaseLike` over Node 22+ built-in `node:sqlite`.
 * Keeps 100% SQL schema, encryption-at-rest, and batch transaction parity with Cloudflare D1.
 */
export function createFileSqliteD1Adapter(
  dbPath: string,
  options?: { readOnly?: boolean }
): FileSqliteD1Handle {
  // Read-only: SQLite itself refuses every write on this connection. Nothing is created, the
  // journal mode is left as it is, and no checkpoint is run on close.
  const readOnly = options?.readOnly === true;
  if (readOnly && dbPath === ':memory:') {
    throw new Error('A read-only SQLite adapter needs an existing database file.');
  }
  if (dbPath !== ':memory:' && !readOnly) {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Best-effort permission hardening (no-op on platforms without POSIX mode bits).
    }
  }

  const sqlite = readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
  if (dbPath !== ':memory:' && !readOnly) {
    sqlite.exec('PRAGMA journal_mode = WAL;');
    sqlite.exec('PRAGMA synchronous = NORMAL;');
    try {
      fs.chmodSync(path.resolve(dbPath), 0o600);
    } catch {
      // Best-effort permission hardening (no-op on platforms without POSIX mode bits).
    }
  }
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA cache_size = -16000;');

  const MAX_STATEMENT_CACHE = 256;
  const statementCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  const getPrepared = (sql: string) => {
    const upper = sql.trimStart().toUpperCase();
    const isCacheable =
      upper.startsWith('SELECT') ||
      upper.startsWith('INSERT') ||
      upper.startsWith('UPDATE') ||
      upper.startsWith('DELETE');
    if (!isCacheable) {
      if (upper.startsWith('CREATE') || upper.startsWith('ALTER') || upper.startsWith('DROP')) {
        statementCache.clear();
      }
      return sqlite.prepare(sql);
    }
    const cached = statementCache.get(sql);
    if (cached) return cached;
    const stmt = sqlite.prepare(sql);
    if (statementCache.size >= MAX_STATEMENT_CACHE) {
      const oldest = statementCache.keys().next().value;
      if (oldest !== undefined) statementCache.delete(oldest);
    }
    statementCache.set(sql, stmt);
    return stmt;
  };

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      for (let i = 0; i < values.length; i += 1) {
        if (values[i] === undefined) {
          throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for value at bind index ${i}.`);
        }
      }
      const next = new SqlitePrepared(this.sql);
      next.params = values;
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = getPrepared(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((st) => (st as SqlitePrepared)._runInTransaction());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // Ignore secondary rollback error if SQLite already rolled back.
        }
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      statementCache.clear();
      sqlite.exec(query);
      return { count: 1 };
    }
  };

  let closed = false;
  const checkpointAndClose = () => {
    if (closed) return;
    closed = true;
    try {
      if (dbPath !== ':memory:' && !readOnly) {
        sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } catch {
      // Best-effort WAL flush on shutdown.
    }
    try {
      sqlite.close();
    } catch {
      // Already closed.
    }
  };

  return { db, sqlite, dbPath, checkpointAndClose };
}

/**
 * VPS key-rotation helper: re-encrypts stored credentials with the primary APP_ENCRYPTION_KEY and
 * then verifies, using the primary key ONLY, that nothing is left on a previous key.
 *
 * Run from the release checkout as the service account with the service environment loaded
 * (SQLITE_DB_PATH, APP_ENCRYPTION_KEY, APP_ENCRYPTION_KEY_PREVIOUS):
 *
 *   npx tsx scripts/vps-reencrypt-credentials.ts                 # re-encrypt, then verify
 *   npx tsx scripts/vps-reencrypt-credentials.ts --verify-only   # read-only check
 *
 * Exit code 0 only when every stored credential decrypts with the primary key alone. It never
 * edits the environment and never removes a fallback key.
 */
import fs from 'node:fs';
import { resolveSqliteEncryptionStartup } from '../server/security/crypto.js';
import { D1PlatformRepository } from '../server/storage/d1Repository.js';
import { createFileSqliteD1Adapter } from '../server/storage/sqliteD1Adapter.js';

const MAX_REENCRYPT_PASSES = 5;

async function main(): Promise<number> {
  const verifyOnly = process.argv.includes('--verify-only');
  const verifyReadable = process.argv.includes('--verify-readable');
  const isReadOnlyMode = verifyOnly || verifyReadable;
  const dbPath = (process.env.SQLITE_DB_PATH || '').trim();
  if (!dbPath) {
    console.error('SQLITE_DB_PATH is not set. Load the service environment first.');
    return 2;
  }
  // The adapter would create an empty database, and an empty database trivially reports 0 left.
  if (!fs.existsSync(dbPath)) {
    console.error(`SQLITE_DB_PATH does not exist: ${dbPath}`);
    return 2;
  }
  const enc = resolveSqliteEncryptionStartup(process.env.APP_ENCRYPTION_KEY, 'true');
  const previousKeys = (process.env.APP_ENCRYPTION_KEY_PREVIOUS || '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);

  // --verify-only / --verify-readable open the database read-only: SQLite rejects any write, and
  // the adapter skips directory creation, journal-mode changes and the checkpoint on close.
  const handle = createFileSqliteD1Adapter(dbPath, { readOnly: isReadOnlyMode });
  try {
    const repo = new D1PlatformRepository(handle.db, {
      encryptionKey: enc.encryptionKey,
      previousEncryptionKeys: previousKeys,
      requireEncryptionKey: true
    });
    let report = await repo.verifyStoredCredentialEncryption({
      readOnly: isReadOnlyMode,
      allowPreviousKeys: verifyReadable
    });
    const remaining = () =>
      report.notOnPrimaryKey.oauthCredentials + report.notOnPrimaryKey.totpSecrets + report.notOnPrimaryKey.oauthApps;

    if (!isReadOnlyMode) {
      for (let pass = 1; pass <= MAX_REENCRYPT_PASSES && remaining() > 0; pass += 1) {
        const updated = await repo.reencryptStoredCredentials();
        console.log(`re-encrypt pass ${pass}: updated ${JSON.stringify(updated)}`);
        report = await repo.verifyStoredCredentialEncryption();
      }
    }

    if (verifyReadable) {
      console.log(`values checked with configured primary + fallback keys: ${report.checked}`);
      console.log(`unreadable with configured keys: ${JSON.stringify(report.notOnPrimaryKey)}`);
      if (remaining() > 0) {
        console.error(
          'Some stored credentials could not be decrypted with APP_ENCRYPTION_KEY and APP_ENCRYPTION_KEY_PREVIOUS.'
        );
        return 1;
      }
      console.log('All stored credentials decrypt cleanly with the configured key set.');
      return 0;
    }

    console.log(`values checked with the primary key only: ${report.checked}`);
    console.log(`NOT on the primary key: ${JSON.stringify(report.notOnPrimaryKey)}`);
    if (remaining() > 0) {
      console.error(
        'Some stored credentials are not readable with the primary key alone. Keep APP_ENCRYPTION_KEY_PREVIOUS and run this command again.'
      );
      return 1;
    }
    console.log('All stored credentials decrypt with the primary key alone.');
    return 0;
  } finally {
    handle.checkpointAndClose();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 2;
  });

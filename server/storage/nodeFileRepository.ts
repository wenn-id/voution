import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createEmptySnapshot,
  MemoryPlatformRepository,
  type PlatformSnapshot
} from './memoryRepository.js';

export class NodeFilePlatformRepository extends MemoryPlatformRepository {
  private readonly filePath: string;
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath?: string) {
    super(createEmptySnapshot(), async (snapshot) => {
      await this.writeSnapshot(snapshot);
    });
    this.driver = 'local-file';
    this.filePath =
      filePath ?? path.resolve(process.cwd(), 'server', 'data', 'platform-db.json');
  }

  override async ensureReady(): Promise<void> {
    if (this.loaded) return;
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf-8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') {
        this.loaded = true;
        await this.writeSnapshot(this.data);
        return;
      }
      throw err;
    }

    let parsed: Partial<PlatformSnapshot>;
    try {
      parsed = JSON.parse(raw) as Partial<PlatformSnapshot>;
    } catch (err) {
      throw new Error(
        `Corrupt local database JSON at ${this.filePath}: ${err instanceof Error ? err.message : 'parse error'}. Refusing to overwrite file.`
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        `Corrupt local database JSON at ${this.filePath}: expected root object. Refusing to overwrite file.`
      );
    }

    this.data = {
      ...createEmptySnapshot(),
      ...parsed,
      globalMeta: {
        ...createEmptySnapshot().globalMeta,
        ...(parsed.globalMeta ?? {})
      }
    };
    this.loaded = true;
    await this.backfillDerivedIndexes();
    await this.scrubHistoricalTelemetry();
  }

  private async writeSnapshot(snapshot: PlatformSnapshot): Promise<void> {
    const serialized = JSON.stringify(snapshot, null, 2);
    const task = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      try {
        await fs.writeFile(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
        await fs.chmod(tmpPath, 0o600).catch(() => {});
        await fs.rename(tmpPath, this.filePath);
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
    });
    this.writeQueue = task.catch(() => {});
    return task;
  }
}

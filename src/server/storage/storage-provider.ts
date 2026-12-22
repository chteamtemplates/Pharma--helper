import fs from 'node:fs/promises';
import path from 'node:path';
import { snapshotCoordinationMutex } from './snapshot-lock';

export interface StoragePutResult {
  key: string;
  sizeBytes: number;
}

export interface StorageProvider {
  put(key: string, data: Buffer): Promise<StoragePutResult>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

/**
 * Local filesystem storage provider with strict path-confinement validation.
 * Kept behind StorageProvider so Phase 6/8 can swap to S3/R2/Object Storage cleanly.
 */
export class LocalFilesystemStorage implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir = process.env.STORAGE_DIR || path.resolve(process.cwd(), 'uploads')) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafeKey(key: string): string {
    const cleanKey = key.replace(/^\/+/, '');
    if (!cleanKey || cleanKey.includes('\0')) {
      throw new Error('Invalid storage key');
    }
    const resolved = path.resolve(this.baseDir, cleanKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Storage path traversal rejected');
    }
    return resolved;
  }

  async put(key: string, data: Buffer): Promise<StoragePutResult> {
    const targetPath = this.resolveSafeKey(key);
    return snapshotCoordinationMutex.runExclusive(async () => {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, data);
      return { key, sizeBytes: data.byteLength };
    });
  }

  async get(key: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafeKey(key);
    try {
      return await fs.readFile(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const targetPath = this.resolveSafeKey(key);
    return snapshotCoordinationMutex.runExclusive(async () => {
      try {
        await fs.unlink(targetPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }
    });
  }

  async exists(key: string): Promise<boolean> {
    const targetPath = this.resolveSafeKey(key);
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}

export class AsyncMutex {
  private queue: Array<() => void> = [];
  private locked = false;

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this.locked) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.locked = true;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) {
        next();
      } else {
        this.locked = false;
      }
    }
  }
}

/**
 * Coordinates SQLite snapshot capture and local STORAGE_DIR file walks so
 * concurrent uploads/writes cannot interleave inconsistently with backups.
 */
export const snapshotCoordinationMutex = new AsyncMutex();

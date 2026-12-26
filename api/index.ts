import type { Request, Response } from 'express';
import { createApiApp } from '../server';
import { createDatabase } from '../src/server/db/client';

type ExpressApp = Awaited<ReturnType<typeof createApiApp>>['app'];

let appPromise: Promise<ExpressApp> | null = null;

async function getApp(): Promise<ExpressApp> {
  if (!appPromise) {
    appPromise = (async () => {
      const conn = await createDatabase();
      const { app } = await createApiApp(conn, {
        skipStartupReconciliation: true,
      });
      return app;
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(req: Request, res: Response): Promise<void> {
  try {
    const app = await getApp();
    app(req, res);
  } catch (err) {
    console.error(
      '[vercel-api] Initialization failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
    res.status(500).json({ error: 'Server initialization failed' });
  }
}

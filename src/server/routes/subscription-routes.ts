import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { requireAuth, requirePermission } from '../auth/middleware';
import type { DatabaseConnection } from '../db/client';
import { SlidingWindowRateLimiter } from '../services/rate-limit';
import { SubscriptionError, SubscriptionService } from '../services/subscription-service';

function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function handleError(res: Response, err: unknown, fallbackLabel: string): void {
  if (err instanceof SubscriptionError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[subscription-routes] ${fallbackLabel}:`, err);
  res.status(500).json({ error: 'Internal server error' });
}

export function createSubscriptionRouter(
  conn: DatabaseConnection,
  options?: { nowProvider?: () => Date }
) {
  const router = express.Router();
  const service = new SubscriptionService(conn, options?.nowProvider);
  const requestRateLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
  const adminActionRateLimiter = new SlidingWindowRateLimiter(60, 5 * 60 * 1000);

  // Student endpoints
  router.get(
    '/subscription/status',
    requireAuth,
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const status = await service.getUserStatus(req.currentUser!.id);
        res.setHeader('Cache-Control', 'no-store');
        res.json(status);
      } catch (err) {
        handleError(res, err, 'status failed');
      }
    })
  );

  router.post(
    '/subscription/requests',
    requireAuth,
    asyncRoute(async (req: Request, res: Response) => {
      const userId = req.currentUser!.id;
      const limit = requestRateLimiter.check(`subreq:${userId}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: 'Too many requests, please wait before submitting again.',
          code: 'RATE_LIMITED',
        });
        return;
      }

      try {
        const result = await service.createOrUpdatePendingRequest(userId, req.body);
        res.status(result.updatedExisting ? 200 : 201).json(result);
      } catch (err) {
        handleError(res, err, 'create request failed');
      }
    })
  );

  // Admin endpoints (strictly gated by admin:console)
  router.get(
    '/admin/subscription/requests',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
      const allowed = new Set(['all', 'pending', 'approved', 'rejected', 'cancelled']);
      const status = (allowed.has(rawStatus) ? rawStatus : 'all') as
        | 'all'
        | 'pending'
        | 'approved'
        | 'rejected'
        | 'cancelled';

      try {
        const requests = await service.listAdminRequests(status);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ requests });
      } catch (err) {
        handleError(res, err, 'admin list requests failed');
      }
    })
  );

  router.get(
    '/admin/subscription/users',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      try {
        const usersList = await service.searchUsersForPlanAdmin(search);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ users: usersList });
      } catch (err) {
        handleError(res, err, 'admin search users failed');
      }
    })
  );

  router.post(
    '/admin/subscription/requests/:id/approve',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const adminId = req.currentUser!.id;
      const limit = adminActionRateLimiter.check(`subadmin:${adminId}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const requestId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!requestId) {
        res.status(400).json({ error: 'Invalid request ID', code: 'VALIDATION_ERROR' });
        return;
      }

      try {
        const result = await service.approveRequest(requestId, adminId, req.body);
        res.json(result);
      } catch (err) {
        handleError(res, err, 'approve request failed');
      }
    })
  );

  router.post(
    '/admin/subscription/requests/:id/reject',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const adminId = req.currentUser!.id;
      const limit = adminActionRateLimiter.check(`subadmin:${adminId}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const requestId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!requestId) {
        res.status(400).json({ error: 'Invalid request ID', code: 'VALIDATION_ERROR' });
        return;
      }

      try {
        const request = await service.rejectRequest(requestId, adminId, req.body);
        res.json({ request });
      } catch (err) {
        handleError(res, err, 'reject request failed');
      }
    })
  );

  router.post(
    '/admin/users/:id/plan',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const adminId = req.currentUser!.id;
      const limit = adminActionRateLimiter.check(`subadmin:${adminId}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const targetUserId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!targetUserId) {
        res.status(400).json({ error: 'Invalid user ID', code: 'VALIDATION_ERROR' });
        return;
      }

      try {
        const user = await service.setUserPlanDirect(targetUserId, adminId, req.body);
        res.json({ user });
      } catch (err) {
        handleError(res, err, 'direct plan update failed');
      }
    })
  );

  return router;
}

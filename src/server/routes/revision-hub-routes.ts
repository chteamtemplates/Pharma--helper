import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../auth/middleware';
import type { DatabaseConnection } from '../db/client';
import { RevisionHubError, RevisionHubService } from '../services/revision-hub-service';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function handleError(res: Response, err: unknown, label: string): void {
  if (err instanceof RevisionHubError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[revision-hub ${label}]`, err instanceof Error ? err.message : String(err));
  res.status(500).json({ error: 'Internal server error' });
}

const yearQuerySchema = z.coerce.number().int().min(1).max(6).default(2);

export function createRevisionHubRouter(conn: DatabaseConnection): Router {
  const router = Router();
  const service = new RevisionHubService(conn);

  // Authenticated student & staff routes
  router.get(
    '/revision/modules',
    requireAuth,
    asyncHandler(async (req, res) => {
      const parsedYear = yearQuerySchema.safeParse(req.query.year ?? 2);
      if (!parsedYear.success) {
        res.status(400).json({ error: 'year must be between 1 and 6', code: 'VALIDATION_ERROR' });
        return;
      }
      try {
        const result = await service.listModulesWithStats(req.currentUser!.id, parsedYear.data);
        res.json(result);
      } catch (err) {
        handleError(res, err, 'list-modules');
      }
    })
  );

  router.get(
    '/revision/search',
    requireAuth,
    asyncHandler(async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const rawYear = req.query.year;
      const yearParsed = rawYear !== undefined ? yearQuerySchema.safeParse(rawYear) : null;
      const yearLevel = yearParsed?.success ? yearParsed.data : undefined;
      try {
        const includeUnpublished = req.currentUser!.role === 'admin';
        const result = await service.searchResources(q, yearLevel, includeUnpublished);
        res.json(result);
      } catch (err) {
        handleError(res, err, 'search-resources');
      }
    })
  );

  router.get(
    '/revision/modules/:slug',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const includeUnpublished = req.currentUser!.role === 'admin';
        const detail = await service.getModuleDetailBySlug(
          req.currentUser!.id,
          String(req.params.slug),
          includeUnpublished
        );
        res.json(detail);
      } catch (err) {
        handleError(res, err, 'module-detail');
      }
    })
  );

  router.get(
    '/revision/resources/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const includeUnpublished = req.currentUser!.role === 'admin';
        const resource = await service.getResourceById(
          String(req.params.id),
          includeUnpublished
        );
        res.json(resource);
      } catch (err) {
        handleError(res, err, 'resource-detail');
      }
    })
  );

  router.post(
    '/revision/progress',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const progress = await service.upsertProgress(req.currentUser!.id, req.body);
        res.json(progress);
      } catch (err) {
        handleError(res, err, 'upsert-progress');
      }
    })
  );

  router.get(
    '/revision/questions',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const result = await service.listQuestions(req.currentUser!.id, req.query);
        res.json(result);
      } catch (err) {
        handleError(res, err, 'list-questions');
      }
    })
  );

  router.post(
    '/revision/questions/:id/bookmark',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const result = await service.toggleBookmark(req.currentUser!.id, String(req.params.id));
        res.json(result);
      } catch (err) {
        handleError(res, err, 'toggle-bookmark');
      }
    })
  );

  // Admin-only CRUD endpoints (strictly admin:console permission)
  router.post(
    '/admin/revision/modules',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const created = await service.adminCreateModule(req.body);
        res.status(201).json(created);
      } catch (err) {
        handleError(res, err, 'admin-create-module');
      }
    })
  );

  router.patch(
    '/admin/revision/modules/:id',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const updated = await service.adminUpdateModule(String(req.params.id), req.body);
        res.json(updated);
      } catch (err) {
        handleError(res, err, 'admin-update-module');
      }
    })
  );

  router.delete(
    '/admin/revision/modules/:id',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const deleted = await service.adminDeleteModule(String(req.params.id));
        res.json(deleted);
      } catch (err) {
        handleError(res, err, 'admin-delete-module');
      }
    })
  );

  router.post(
    '/admin/revision/resources',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const created = await service.adminCreateResource(req.body);
        res.status(201).json(created);
      } catch (err) {
        handleError(res, err, 'admin-create-resource');
      }
    })
  );

  router.patch(
    '/admin/revision/resources/:id',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const updated = await service.adminUpdateResource(String(req.params.id), req.body);
        res.json(updated);
      } catch (err) {
        handleError(res, err, 'admin-update-resource');
      }
    })
  );

  router.delete(
    '/admin/revision/resources/:id',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const deleted = await service.adminDeleteResource(String(req.params.id));
        res.json(deleted);
      } catch (err) {
        handleError(res, err, 'admin-delete-resource');
      }
    })
  );

  router.post(
    '/admin/revision/sync',
    requirePermission('admin:console'),
    asyncHandler(async (_req, res) => {
      try {
        const summary = await service.adminSyncExistingContent();
        res.json(summary);
      } catch (err) {
        handleError(res, err, 'admin-sync-existing-content');
      }
    })
  );

  return router;
}

import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { requireAuth, requirePermission } from '../auth/middleware';
import type { DatabaseConnection } from '../db/client';
import {
  StudioPublicationError,
  StudioPublicationService,
} from '../services/studio-publication-service';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function handleError(res: Response, err: unknown, label: string): void {
  if (err instanceof StudioPublicationError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[studio-publications ${label}]`, err instanceof Error ? err.message : String(err));
  res.status(500).json({ error: 'Internal server error' });
}

export function createStudioPublicationRouter(conn: DatabaseConnection): Router {
  const router = Router();
  const service = new StudioPublicationService(conn);

  // Authenticated student read endpoint for curated published chapter summary
  router.get(
    '/revision/resources/:resourceId/summary',
    requireAuth,
    asyncHandler(async (req, res) => {
      try {
        const includeUnpublished = req.currentUser!.role === 'admin';
        const result = await service.getPublishedSummaryForResource(
          String(req.params.resourceId),
          includeUnpublished
        );
        res.json(result);
      } catch (err) {
        handleError(res, err, 'get-chapter-summary');
      }
    })
  );

  // Admin-only routes (strictly gated by admin:console)
  router.get(
    '/admin/studio/resources/search',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const result = await service.searchResources(req.query);
        res.json(result);
      } catch (err) {
        handleError(res, err, 'admin-search-resources');
      }
    })
  );

  router.get(
    '/admin/studio/artifacts/:artifactId/publications',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const result = await service.getArtifactPublications(
          String(req.params.artifactId),
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        handleError(res, err, 'admin-artifact-publications');
      }
    })
  );

  router.post(
    '/admin/studio/artifacts/:artifactId/publish',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const result = await service.publishArtifact(
          String(req.params.artifactId),
          req.currentUser!.id,
          req.body
        );
        res.status(200).json(result);
      } catch (err) {
        handleError(res, err, 'admin-publish-artifact');
      }
    })
  );

  router.delete(
    '/admin/studio/publications/:id',
    requirePermission('admin:console'),
    asyncHandler(async (req, res) => {
      try {
        const result = await service.unpublish(String(req.params.id));
        res.json(result);
      } catch (err) {
        handleError(res, err, 'admin-unpublish');
      }
    })
  );

  return router;
}

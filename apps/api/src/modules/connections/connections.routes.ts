import {
  createConnectionRequestSchema,
  updateConnectionRequestSchema,
  uuidParamSchema,
} from '@queryn/shared';
import { Router, type RequestHandler } from 'express';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { ConnectionsService } from './connections.service.js';

interface ConnectionsRouterDeps {
  connectionsService: ConnectionsService;
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
}

export function createConnectionsRouter(deps: ConnectionsRouterDeps): Router {
  const router = Router();

  const testConnectionRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 15,
    keyPrefix: 'conn-test',
  });

  router.use(deps.requireAuth);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const connections = await deps.connectionsService.list(req.user!.id);
      res.status(200).json({
        success: true,
        data: { connections },
      });
    }),
  );

  router.post(
    '/',
    deps.requireCsrf,
    validateRequest(createConnectionRequestSchema, 'body'),
    asyncHandler(async (req, res) => {
      const connection = await deps.connectionsService.create(req.user!.id, req.body);
      res.status(201).json({
        success: true,
        data: { connection },
      });
    }),
  );

  router.get(
    '/:id',
    validateRequest(uuidParamSchema, 'params'),
    asyncHandler(async (req, res) => {
      const connection = await deps.connectionsService.getById(req.user!.id, req.params.id!);
      res.status(200).json({
        success: true,
        data: { connection },
      });
    }),
  );

  router.patch(
    '/:id',
    deps.requireCsrf,
    validateRequest(uuidParamSchema, 'params'),
    validateRequest(updateConnectionRequestSchema, 'body'),
    asyncHandler(async (req, res) => {
      const connection = await deps.connectionsService.update(
        req.user!.id,
        req.params.id!,
        req.body,
      );
      res.status(200).json({
        success: true,
        data: { connection },
      });
    }),
  );

  router.delete(
    '/:id',
    deps.requireCsrf,
    validateRequest(uuidParamSchema, 'params'),
    asyncHandler(async (req, res) => {
      await deps.connectionsService.delete(req.user!.id, req.params.id!);
      res.status(200).json({
        success: true,
        data: { deleted: true },
      });
    }),
  );

  router.post(
    '/:id/test',
    deps.requireCsrf,
    testConnectionRateLimiter,
    validateRequest(uuidParamSchema, 'params'),
    asyncHandler(async (req, res) => {
      const result = await deps.connectionsService.testConnection(req.user!.id, req.params.id!);
      res.status(200).json({
        success: true,
        data: result,
      });
    }),
  );

  return router;
}

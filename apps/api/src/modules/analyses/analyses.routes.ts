import {
  createAnalysisRequestSchema,
  listAnalysesQuerySchema,
  uuidParamSchema,
} from '@queryn/shared';
import { Router, type RequestHandler } from 'express';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { AnalysesService } from './analyses.service.js';

interface AnalysesRouterDeps {
  analysesService: AnalysesService;
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
}

export function createAnalysesRouter(deps: AnalysesRouterDeps): Router {
  const router = Router();

  const analysisRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'analyses-run',
  });

  router.use(deps.requireAuth);

  router.post(
    '/',
    deps.requireCsrf,
    analysisRateLimiter,
    validateRequest(createAnalysisRequestSchema, 'body'),
    asyncHandler(async (req, res) => {
      const analysis = await deps.analysesService.createAnalysis(req.user!.id, req.body);
      res.status(201).json({
        success: true,
        data: { analysis },
      });
    }),
  );

  router.get(
    '/',
    validateRequest(listAnalysesQuerySchema, 'query'),
    asyncHandler(async (req, res) => {
      const result = await deps.analysesService.list(req.user!.id, req.query as never);
      res.status(200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.get(
    '/:id',
    validateRequest(uuidParamSchema, 'params'),
    asyncHandler(async (req, res) => {
      const analysis = await deps.analysesService.getById(req.user!.id, req.params.id!);
      res.status(200).json({
        success: true,
        data: { analysis },
      });
    }),
  );

  router.delete(
    '/:id',
    deps.requireCsrf,
    validateRequest(uuidParamSchema, 'params'),
    asyncHandler(async (req, res) => {
      await deps.analysesService.delete(req.user!.id, req.params.id!);
      res.status(200).json({
        success: true,
        data: { deleted: true },
      });
    }),
  );

  return router;
}

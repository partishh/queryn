import { ERROR_CODES } from '@queryn/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, NotFoundError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new NotFoundError('Route not found.'));
};

export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const requestId = req.requestId ?? 'unknown';

    if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
      res.status(400).json({
        success: false,
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Malformed JSON request body.',
          requestId,
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        success: false,
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Request validation failed.',
          requestId,
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
      return;
    }

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        logger.error('Application error', {
          requestId,
          code: err.code,
          statusCode: err.statusCode,
          method: req.method,
          path: req.path,
          cause: err.cause,
        });
      }
      res.status(err.statusCode).json({
        success: false,
        error: {
          code: err.code,
          message: err.exposeMessage ? err.message : 'An internal server error occurred.',
          requestId,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    logger.error('Unhandled error', {
      requestId,
      method: req.method,
      path: req.path,
      error: err,
    });

    res.status(500).json({
      success: false,
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'An unexpected internal error occurred.',
        requestId,
      },
    });
  };
}

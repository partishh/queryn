import type { RequestHandler } from 'express';
import type { ZodSchema } from 'zod';
import { ValidationError } from '../utils/errors.js';

type ValidationTarget = 'body' | 'params' | 'query';

export function validateRequest<T>(schema: ZodSchema<T>, target: ValidationTarget = 'body'): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req[target]);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      next(new ValidationError('Request validation failed.', details));
      return;
    }
    (req as unknown as Record<string, unknown>)[target] = result.data;
    next();
  };
}

import type { RequestHandler } from 'express';
import type { AuthService } from '../modules/auth/auth.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { UnauthorizedError } from '../utils/errors.js';

export const SESSION_COOKIE_NAME = 'queryn_session';

export function createRequireAuth(authService: AuthService): RequestHandler {
  return asyncHandler(async (req, _res, next) => {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof token !== 'string' || token.length < 16) {
      throw new UnauthorizedError('Authentication is required.');
    }

    const session = await authService.getSession(token);
    if (!session) {
      throw new UnauthorizedError('Session is invalid or expired.');
    }

    req.user = session.user;
    req.sessionId = session.sessionId;
    next();
  });
}

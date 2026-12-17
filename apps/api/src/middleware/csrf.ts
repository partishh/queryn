import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, RequestHandler, Response } from 'express';
import { ForbiddenError } from '../utils/errors.js';

export const CSRF_COOKIE_NAME = 'queryn_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function issueCsrfCookie(
  res: Response,
  options: { secure: boolean; maxAgeMs: number },
): string {
  const token = randomBytes(24).toString('base64url');
  const cookieOptions: CookieOptions = {
    httpOnly: false,
    secure: options.secure,
    sameSite: 'lax',
    path: '/',
    maxAge: options.maxAgeMs,
  };
  res.cookie(CSRF_COOKIE_NAME, token, cookieOptions);
  return token;
}

export function createOriginCheck(allowedOrigin: string): RequestHandler {
  const expectedOrigin = new URL(allowedOrigin).origin;
  return (req, _res, next) => {
    if (!MUTATING_METHODS.has(req.method)) {
      next();
      return;
    }
    const origin = req.header('origin');
    if (origin && origin !== expectedOrigin) {
      next(new ForbiddenError('Request origin is not allowed.'));
      return;
    }
    next();
  };
}

export function createRequireCsrf(allowedOrigin: string): RequestHandler {
  const expectedOrigin = new URL(allowedOrigin).origin;

  return (req, _res, next) => {
    if (!MUTATING_METHODS.has(req.method)) {
      next();
      return;
    }

    const origin = req.header('origin');
    if (origin && origin !== expectedOrigin) {
      next(new ForbiddenError('Request origin is not allowed.'));
      return;
    }

    const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.header(CSRF_HEADER_NAME);

    if (
      typeof cookieToken !== 'string' ||
      typeof headerToken !== 'string' ||
      cookieToken.length === 0 ||
      cookieToken.length !== headerToken.length
    ) {
      next(new ForbiddenError('Invalid or missing CSRF token.'));
      return;
    }

    const cookieBuf = Buffer.from(cookieToken);
    const headerBuf = Buffer.from(headerToken);
    if (!timingSafeEqual(cookieBuf, headerBuf)) {
      next(new ForbiddenError('Invalid or missing CSRF token.'));
      return;
    }

    next();
  };
}

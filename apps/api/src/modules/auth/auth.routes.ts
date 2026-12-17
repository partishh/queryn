import { loginRequestSchema, registerRequestSchema } from '@queryn/shared';
import { Router, type RequestHandler } from 'express';
import { SESSION_COOKIE_NAME } from '../../middleware/auth.js';
import {
  CSRF_COOKIE_NAME,
  createOriginCheck,
  issueCsrfCookie,
} from '../../middleware/csrf.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import type { AuthService } from './auth.service.js';

interface AuthRouterDeps {
  authService: AuthService;
  requireAuth: RequestHandler;
  requireCsrf: RequestHandler;
  cookieSecure: boolean;
  sessionTtlSeconds: number;
  appOrigin: string;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const maxAgeMs = deps.sessionTtlSeconds * 1000;
  const originCheck = createOriginCheck(deps.appOrigin);

  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'auth',
    keyGenerator: (req) => req.ip ?? 'unknown',
  });

  function setAuthCookies(
    res: Parameters<RequestHandler>[1],
    sessionToken: string,
    expiresAt: Date,
  ): string {
    res.cookie(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      secure: deps.cookieSecure,
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
    return issueCsrfCookie(res, { secure: deps.cookieSecure, maxAgeMs });
  }

  router.post(
    '/register',
    originCheck,
    authRateLimiter,
    validateRequest(registerRequestSchema, 'body'),
    asyncHandler(async (req, res) => {
      const { email, password } = req.body;
      const { user, sessionToken, expiresAt } = await deps.authService.register(email, password);
      const csrfToken = setAuthCookies(res, sessionToken, expiresAt);

      res.status(201).json({
        success: true,
        data: { user, csrfToken },
      });
    }),
  );

  router.post(
    '/login',
    originCheck,
    authRateLimiter,
    validateRequest(loginRequestSchema, 'body'),
    asyncHandler(async (req, res) => {
      const { email, password } = req.body;
      const previousToken =
        typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
          ? req.cookies[SESSION_COOKIE_NAME]
          : undefined;
      const { user, sessionToken, expiresAt } = await deps.authService.login(
        email,
        password,
        previousToken,
      );
      const csrfToken = setAuthCookies(res, sessionToken, expiresAt);

      res.status(200).json({
        success: true,
        data: { user, csrfToken },
      });
    }),
  );

  router.post(
    '/logout',
    deps.requireAuth,
    deps.requireCsrf,
    asyncHandler(async (req, res) => {
      if (req.sessionId) {
        await deps.authService.revokeSessionById(req.sessionId);
      }

      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        secure: deps.cookieSecure,
        sameSite: 'lax',
        path: '/',
      });
      res.clearCookie(CSRF_COOKIE_NAME, {
        httpOnly: false,
        secure: deps.cookieSecure,
        sameSite: 'lax',
        path: '/',
      });

      res.status(200).json({
        success: true,
        data: { loggedOut: true },
      });
    }),
  );

  router.get(
    '/me',
    deps.requireAuth,
    asyncHandler(async (req, res) => {
      let csrfToken = req.cookies?.[CSRF_COOKIE_NAME];
      if (typeof csrfToken !== 'string' || csrfToken.length === 0) {
        csrfToken = issueCsrfCookie(res, { secure: deps.cookieSecure, maxAgeMs });
      }
      res.status(200).json({
        success: true,
        data: {
          user: req.user,
          csrfToken,
        },
      });
    }),
  );

  return router;
}

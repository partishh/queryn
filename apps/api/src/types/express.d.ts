import type { UserDto } from '@queryn/shared';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      user?: UserDto;
      sessionId?: string;
    }
  }
}

export {};

import { ERROR_CODES, type ErrorCode } from '@queryn/shared';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: unknown;
  public readonly exposeMessage: boolean;

  constructor(options: {
    message: string;
    statusCode: number;
    code: ErrorCode;
    details?: unknown;
    exposeMessage?: boolean;
    cause?: unknown;
  }) {
    super(options.message, options.cause ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.exposeMessage = options.exposeMessage ?? options.statusCode < 500;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Invalid request input.', details?: unknown) {
    super({
      message,
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
      details,
    });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication is required.') {
    super({
      message,
      statusCode: 401,
      code: ERROR_CODES.UNAUTHORIZED,
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied.') {
    super({
      message,
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Requested resource was not found.') {
    super({
      message,
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict.') {
    super({
      message,
      statusCode: 409,
      code: ERROR_CODES.CONFLICT,
    });
  }
}

export class UnsupportedSqlError extends AppError {
  constructor(message: string, details?: unknown) {
    super({
      message,
      statusCode: 422,
      code: ERROR_CODES.UNSUPPORTED_SQL,
      details,
    });
  }
}

export class InvalidPlanError extends AppError {
  constructor(message = 'Target database returned an invalid or unsupported execution plan.') {
    super({
      message,
      statusCode: 422,
      code: ERROR_CODES.INVALID_PLAN,
    });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests. Please try again later.') {
    super({
      message,
      statusCode: 429,
      code: ERROR_CODES.RATE_LIMITED,
    });
  }
}

export class ConcurrencyLimitError extends AppError {
  constructor(message = 'Too many concurrent analyses are running. Please wait and retry.') {
    super({
      message,
      statusCode: 429,
      code: ERROR_CODES.CONCURRENCY_LIMIT_EXCEEDED,
    });
  }
}

export class NetworkPolicyError extends AppError {
  constructor(message = 'Target database host or port is not permitted by network policy.') {
    super({
      message,
      statusCode: 400,
      code: ERROR_CODES.NETWORK_POLICY_VIOLATION,
    });
  }
}

export class DatabaseConnectionError extends AppError {
  constructor(message = 'Unable to connect to the target database.', cause?: unknown) {
    super({
      message,
      statusCode: 502,
      code: ERROR_CODES.DATABASE_CONNECTION_FAILED,
      exposeMessage: true,
      cause,
    });
  }
}

export class TargetQueryError extends AppError {
  constructor(message = 'Target query execution failed.', cause?: unknown) {
    super({
      message,
      statusCode: 502,
      code: ERROR_CODES.TARGET_QUERY_FAILED,
      exposeMessage: true,
      cause,
    });
  }
}

export class QueryTimeoutError extends AppError {
  constructor(message = 'Target database query timed out.', cause?: unknown) {
    super({
      message,
      statusCode: 504,
      code: ERROR_CODES.QUERY_TIMEOUT,
      exposeMessage: true,
      cause,
    });
  }
}

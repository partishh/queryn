export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'tokenhash',
  'token_hash',
  'session',
  'sessionsecret',
  'cookie',
  'set-cookie',
  'authorization',
  'x-csrf-token',
  'csrf',
  'encryptedcredentials',
  'encrypted_credentials',
  'encryptionkey',
  'credential_encryption_key',
  'querytext',
  'query_text',
  'query',
  'connectionstring',
  'app_database_url',
]);

const CONNECTION_STRING_PATTERN = /\bpostgres(?:ql)?:\/\/[^\s'"]+/gi;

export function redactString(input: string): string {
  return input.replace(CONNECTION_STRING_PATTERN, 'postgresql://[REDACTED]');
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }
  if (Buffer.isBuffer(value)) {
    return '[REDACTED_BUFFER]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(level: LogLevel): Logger {
  const minPriority = LEVEL_PRIORITY[level];

  function write(entryLevel: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY[entryLevel] < minPriority) return;
    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level: entryLevel,
      message: redactString(message),
    };
    if (meta) {
      record.meta = redactValue(meta);
    }
    const line = JSON.stringify(record);
    if (entryLevel === 'error' || entryLevel === 'warn') {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  }

  return {
    debug: (message, meta) => write('debug', message, meta),
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
  };
}

import { z } from 'zod';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((val) => val === 'true' || val === '1');

const optionalCsvList = z
  .string()
  .optional()
  .transform((val) =>
    val
      ? val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : []
  );

const optionalPortList = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (!val || val.trim() === '') return [];
    const ports: number[] = [];
    for (const part of val.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const num = Number(trimmed);
      if (!Number.isInteger(num) || num < 1 || num > 65535) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid port in ALLOWED_TARGET_PORTS: "${trimmed}"`,
        });
        return z.NEVER;
      }
      ports.push(num);
    }
    return ports;
  });

function parseHexOrBase64Key(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  return null;
}

const encryptionKeySchema = z
  .string()
  .min(1, 'CREDENTIAL_ENCRYPTION_KEY is required')
  .transform((val, ctx) => {
    const buf = parseHexOrBase64Key(val);
    if (!buf || buf.length !== 32) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CREDENTIAL_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex chars or base64.',
      });
      return z.NEVER;
    }
    return buf;
  });

const previousKeysSchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    const map = new Map<number, Buffer>();
    if (!val || val.trim() === '') return map;
    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS must be valid JSON.',
      });
      return z.NEVER;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS must be a JSON object mapping version to key.',
      });
      return z.NEVER;
    }
    for (const [k, v] of Object.entries(parsed)) {
      const version = Number(k);
      if (!Number.isInteger(version) || version < 1 || typeof v !== 'string') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid key entry in CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS for version "${k}".`,
        });
        return z.NEVER;
      }
      const keyBuf = parseHexOrBase64Key(v);
      if (!keyBuf || keyBuf.length !== 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Previous key version ${k} must be a 32-byte hex or base64 key.`,
        });
        return z.NEVER;
      }
      map.set(version, keyBuf);
    }
    return map;
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  APP_DATABASE_URL: z.string().url('APP_DATABASE_URL must be a valid PostgreSQL URL.'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters.'),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(2592000).default(604800),
  COOKIE_SECURE: booleanFromEnv.default('false'),
  APP_ORIGIN: z.string().url('APP_ORIGIN must be a valid URL.').default('http://localhost:5173'),
  CREDENTIAL_ENCRYPTION_KEY: encryptionKeySchema,
  CREDENTIAL_KEY_VERSION: z.coerce.number().int().min(1).default(1),
  CREDENTIAL_ENCRYPTION_KEYS_PREVIOUS: previousKeysSchema,
  MAX_QUERY_LENGTH: z.coerce.number().int().min(100).max(200000).default(20000),
  QUERY_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
  TARGET_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),
  MAX_CONCURRENT_ANALYSES: z.coerce.number().int().min(1).max(64).default(4),
  ALLOW_PRIVATE_TARGETS: booleanFromEnv.default('false'),
  ALLOWED_TARGET_HOSTS: optionalCsvList,
  ALLOWED_TARGET_PORTS: optionalPortList,
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): AppConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

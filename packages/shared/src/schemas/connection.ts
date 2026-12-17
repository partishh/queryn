import { z } from 'zod';
import { SSL_MODES } from '../constants/errors.js';

export const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid resource ID.'),
});

export const connectionHostSchema = z
  .string()
  .trim()
  .min(1, 'Host is required.')
  .max(255, 'Host must be at most 255 characters.')
  .refine(
    (val) => !/[\s@/?#\\]/.test(val) && !val.includes('://'),
    'Host must be a valid hostname or IP address without protocol, credentials, or query characters.'
  );

export const createConnectionRequestSchema = z.object({
  name: z.string().trim().min(1, 'Connection name is required.').max(120),
  host: connectionHostSchema,
  port: z.number().int().min(1).max(65535).default(5432),
  databaseName: z.string().trim().min(1, 'Database name is required.').max(128),
  username: z.string().trim().min(1, 'Username is required.').max(128),
  password: z.string().min(1, 'Password is required.').max(512),
  sslMode: z.enum(SSL_MODES).default('prefer'),
});

export const updateConnectionRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    host: connectionHostSchema.optional(),
    port: z.number().int().min(1).max(65535).optional(),
    databaseName: z.string().trim().min(1).max(128).optional(),
    username: z.string().trim().min(1).max(128).optional(),
    password: z.string().min(1).max(512).optional(),
    sslMode: z.enum(SSL_MODES).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update.',
  });

export type CreateConnectionRequest = z.infer<typeof createConnectionRequestSchema>;
export type UpdateConnectionRequest = z.infer<typeof updateConnectionRequestSchema>;

export interface ConnectionDto {
  id: string;
  name: string;
  host: string;
  port: number;
  databaseName: string;
  username: string;
  sslMode: (typeof SSL_MODES)[number];
  lastTestedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionTestResultDto {
  connectionId: string;
  reachable: boolean;
  databaseVersion: string | null;
  testedAt: string;
  latencyMs: number;
}

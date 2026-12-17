import { z } from 'zod';

export const createAnalysisRequestSchema = z.object({
  connectionId: z.string().uuid('Valid connectionId is required.'),
  query: z.string().trim().min(1, 'SQL query is required.'),
  includeBuffers: z.boolean().default(true),
});

export const listAnalysesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
  connectionId: z.string().uuid().optional(),
});

export type CreateAnalysisRequest = z.infer<typeof createAnalysisRequestSchema>;
export type ListAnalysesQuery = z.infer<typeof listAnalysesQuerySchema>;

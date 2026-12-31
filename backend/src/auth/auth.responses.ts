import { z } from 'zod';
import { assertSameShape, type Equal } from '../common/swagger/same-shape.js';
import { Role } from '../generated/prisma/enums.js';
import type { AuthResult, PublicUser } from './auth.service.js';

// Response schemas for the OpenAPI document. The services return plain objects; these describe
// them, and the checks at the bottom keep the two identical.

export const publicUserSchema = z
  .object({
    id: z.uuid(),
    role: z.enum(Role),
    name: z.string(),
    email: z.string(),
  })
  .meta({ id: 'User' });

export const authResultSchema = z
  .object({
    access_token: z.string().describe('JWT to send as `Authorization: Bearer <token>`'),
    token_type: z.literal('Bearer'),
    expires_in: z.number().int().describe('Seconds until the token expires'),
    user: publicUserSchema,
  })
  .meta({ id: 'AuthResult' });

assertSameShape<Equal<z.infer<typeof publicUserSchema>, PublicUser>>();
assertSameShape<Equal<z.infer<typeof authResultSchema>, AuthResult>>();

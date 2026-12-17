import { createHmac, randomBytes } from 'node:crypto';
import type { UserDto } from '@queryn/shared';
import argon2 from 'argon2';
import type { Pool } from 'pg';
import { ConflictError, UnauthorizedError } from '../../utils/errors.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: Date;
}

interface SessionLookupRow {
  session_id: string;
  user_id: string;
  email: string;
  user_created_at: Date;
}

const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZTEyMw$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function hashSessionToken(token: string, sessionSecret: string): string {
  return createHmac('sha256', sessionSecret).update(token).digest('hex');
}

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly sessionSecret: string,
    private readonly sessionTtlSeconds: number,
  ) {}

  async register(
    email: string,
    password: string,
  ): Promise<{ user: UserDto; sessionToken: string; expiresAt: Date }> {
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });

    let inserted: UserRow;
    try {
      const result = await this.pool.query<UserRow>(
        `INSERT INTO users (email, password_hash)
         VALUES ($1, $2)
         RETURNING id, email, password_hash, created_at`,
        [normalizedEmail, passwordHash],
      );
      inserted = result.rows[0]!;
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
        throw new ConflictError('An account with this email already exists.');
      }
      throw err;
    }

    const { sessionToken, expiresAt } = await this.createSession(inserted.id);
    return {
      user: {
        id: inserted.id,
        email: inserted.email,
        createdAt: inserted.created_at.toISOString(),
      },
      sessionToken,
      expiresAt,
    };
  }

  async login(
    email: string,
    password: string,
    previousToken?: string,
  ): Promise<{ user: UserDto; sessionToken: string; expiresAt: Date }> {
    const normalizedEmail = email.trim().toLowerCase();
    const result = await this.pool.query<UserRow>(
      `SELECT id, email, password_hash, created_at
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [normalizedEmail],
    );

    const userRow = result.rows[0];
    if (!userRow) {
      await argon2.verify(DUMMY_ARGON2_HASH, password).catch(() => false);
      throw new UnauthorizedError('Invalid email or password.');
    }

    const valid = await argon2.verify(userRow.password_hash, password);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    if (previousToken) {
      await this.revokeSessionByToken(previousToken);
    }

    const { sessionToken, expiresAt } = await this.createSession(userRow.id);
    return {
      user: {
        id: userRow.id,
        email: userRow.email,
        createdAt: userRow.created_at.toISOString(),
      },
      sessionToken,
      expiresAt,
    };
  }

  async getSession(rawToken: string): Promise<{ user: UserDto; sessionId: string } | null> {
    if (!rawToken) return null;
    const tokenHash = hashSessionToken(rawToken, this.sessionSecret);
    const result = await this.pool.query<SessionLookupRow>(
      `SELECT s.id AS session_id, u.id AS user_id, u.email, u.created_at AS user_created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash],
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      sessionId: row.session_id,
      user: {
        id: row.user_id,
        email: row.email,
        createdAt: row.user_created_at.toISOString(),
      },
    };
  }

  async revokeSessionById(sessionId: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
  }

  async revokeSessionByToken(rawToken: string): Promise<void> {
    const tokenHash = hashSessionToken(rawToken, this.sessionSecret);
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  private async createSession(userId: string): Promise<{ sessionToken: string; expiresAt: Date }> {
    const sessionToken = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(sessionToken, this.sessionSecret);
    const expiresAt = new Date(Date.now() + this.sessionTtlSeconds * 1000);

    await this.pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [userId, tokenHash, expiresAt],
    );

    return { sessionToken, expiresAt };
  }
}

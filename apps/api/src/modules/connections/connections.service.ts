import { randomUUID } from 'node:crypto';
import type {
  ConnectionDto,
  ConnectionTestResultDto,
  CreateConnectionRequest,
  SslMode,
  UpdateConnectionRequest,
} from '@queryn/shared';
import type { Pool } from 'pg';
import { decryptCredential, encryptCredential, type KeyringConfig } from '../../utils/crypto.js';
import { NotFoundError } from '../../utils/errors.js';
import {
  validateTargetDestination,
  type DnsLookupFn,
  type NetworkPolicyConfig,
  type ValidatedDestination,
} from './networkPolicy.js';
import { testTargetConnectivity } from './targetClient.js';

interface ConnectionRow {
  id: string;
  user_id: string;
  name: string;
  host: string;
  port: number;
  database_name: string;
  username: string;
  ssl_mode: SslMode;
  encrypted_credentials: string;
  encryption_key_version: number;
  last_tested_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface DecryptedTargetConnection {
  connection: ConnectionDto;
  password: string;
  destination: ValidatedDestination;
}

function toConnectionDto(row: ConnectionRow): ConnectionDto {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    databaseName: row.database_name,
    username: row.username,
    sslMode: row.ssl_mode,
    lastTestedAt: row.last_tested_at ? row.last_tested_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class ConnectionsService {
  constructor(
    private readonly pool: Pool,
    private readonly keyring: KeyringConfig,
    private readonly networkPolicy: NetworkPolicyConfig,
    private readonly connectTimeoutMs: number,
    private readonly dnsLookup?: DnsLookupFn,
  ) {}

  async list(userId: string): Promise<ConnectionDto[]> {
    const res = await this.pool.query<ConnectionRow>(
      `SELECT id, user_id, name, host, port, database_name, username, ssl_mode,
              encrypted_credentials, encryption_key_version, last_tested_at, created_at, updated_at
       FROM connections
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId],
    );
    return res.rows.map(toConnectionDto);
  }

  async getById(userId: string, connectionId: string): Promise<ConnectionDto> {
    const row = await this.findOwnedRow(userId, connectionId);
    return toConnectionDto(row);
  }

  async create(userId: string, input: CreateConnectionRequest): Promise<ConnectionDto> {
    await validateTargetDestination(input.host, input.port, this.networkPolicy, this.dnsLookup);

    const connectionId = randomUUID();
    const { payload, keyVersion } = encryptCredential(
      input.password,
      { userId, connectionId },
      this.keyring,
    );

    const res = await this.pool.query<ConnectionRow>(
      `INSERT INTO connections (
         id, user_id, name, host, port, database_name, username, ssl_mode,
         encrypted_credentials, encryption_key_version
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, user_id, name, host, port, database_name, username, ssl_mode,
                 encrypted_credentials, encryption_key_version, last_tested_at, created_at, updated_at`,
      [
        connectionId,
        userId,
        input.name,
        input.host,
        input.port,
        input.databaseName,
        input.username,
        input.sslMode,
        payload,
        keyVersion,
      ],
    );

    return toConnectionDto(res.rows[0]!);
  }

  async update(
    userId: string,
    connectionId: string,
    input: UpdateConnectionRequest,
  ): Promise<ConnectionDto> {
    const existing = await this.findOwnedRow(userId, connectionId);
    const nextHost = input.host ?? existing.host;
    const nextPort = input.port ?? existing.port;

    if (input.host !== undefined || input.port !== undefined) {
      await validateTargetDestination(nextHost, nextPort, this.networkPolicy, this.dnsLookup);
    }

    let encryptedCredentials = existing.encrypted_credentials;
    let encryptionKeyVersion = existing.encryption_key_version;
    if (input.password !== undefined) {
      const encrypted = encryptCredential(
        input.password,
        { userId, connectionId },
        this.keyring,
      );
      encryptedCredentials = encrypted.payload;
      encryptionKeyVersion = encrypted.keyVersion;
    }

    const res = await this.pool.query<ConnectionRow>(
      `UPDATE connections
       SET name = $3,
           host = $4,
           port = $5,
           database_name = $6,
           username = $7,
           ssl_mode = $8,
           encrypted_credentials = $9,
           encryption_key_version = $10,
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id, name, host, port, database_name, username, ssl_mode,
                 encrypted_credentials, encryption_key_version, last_tested_at, created_at, updated_at`,
      [
        connectionId,
        userId,
        input.name ?? existing.name,
        nextHost,
        nextPort,
        input.databaseName ?? existing.database_name,
        input.username ?? existing.username,
        input.sslMode ?? existing.ssl_mode,
        encryptedCredentials,
        encryptionKeyVersion,
      ],
    );

    return toConnectionDto(res.rows[0]!);
  }

  async delete(userId: string, connectionId: string): Promise<void> {
    const res = await this.pool.query(
      'DELETE FROM connections WHERE id = $1 AND user_id = $2',
      [connectionId, userId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundError('Connection not found.');
    }
  }

  async testConnection(userId: string, connectionId: string): Promise<ConnectionTestResultDto> {
    const resolved = await this.resolveTargetForExecution(userId, connectionId);
    const result = await testTargetConnectivity({
      destination: resolved.destination,
      databaseName: resolved.connection.databaseName,
      username: resolved.connection.username,
      password: resolved.password,
      sslMode: resolved.connection.sslMode,
      connectTimeoutMs: this.connectTimeoutMs,
      statementTimeoutMs: 3000,
    });

    const testedAtRes = await this.pool.query<{ last_tested_at: Date }>(
      `UPDATE connections
       SET last_tested_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING last_tested_at`,
      [connectionId, userId],
    );

    return {
      connectionId,
      reachable: true,
      databaseVersion: result.databaseVersion,
      testedAt: testedAtRes.rows[0]!.last_tested_at.toISOString(),
      latencyMs: result.latencyMs,
    };
  }

  async resolveTargetForExecution(
    userId: string,
    connectionId: string,
  ): Promise<DecryptedTargetConnection> {
    const row = await this.findOwnedRow(userId, connectionId);
    const destination = await validateTargetDestination(
      row.host,
      row.port,
      this.networkPolicy,
      this.dnsLookup,
    );
    const password = decryptCredential(
      row.encrypted_credentials,
      { userId, connectionId },
      this.keyring,
    );

    return {
      connection: toConnectionDto(row),
      password,
      destination,
    };
  }

  private async findOwnedRow(userId: string, connectionId: string): Promise<ConnectionRow> {
    const res = await this.pool.query<ConnectionRow>(
      `SELECT id, user_id, name, host, port, database_name, username, ssl_mode,
              encrypted_credentials, encryption_key_version, last_tested_at, created_at, updated_at
       FROM connections
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [connectionId, userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new NotFoundError('Connection not found.');
    }
    return row;
  }
}

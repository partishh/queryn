import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ERROR_CODES } from '@queryn/shared';
import { AppError } from './errors.js';

export interface KeyringConfig {
  activeVersion: number;
  activeKey: Buffer;
  previousKeys?: ReadonlyMap<number, Buffer>;
}

const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

function buildAad(userId: string, connectionId: string): Buffer {
  return Buffer.from(`queryn-conn:${userId}:${connectionId}`, 'utf8');
}

function resolveKey(version: number, keyring: KeyringConfig): Buffer | null {
  if (version === keyring.activeVersion) {
    return keyring.activeKey;
  }
  return keyring.previousKeys?.get(version) ?? null;
}

export function encryptCredential(
  plaintext: string,
  context: { userId: string; connectionId: string },
  keyring: KeyringConfig,
): { payload: string; keyVersion: number } {
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyring.activeKey, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  cipher.setAAD(buildAad(context.userId, context.connectionId));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = `v${keyring.activeVersion}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;

  return {
    payload,
    keyVersion: keyring.activeVersion,
  };
}

export function decryptCredential(
  payload: string,
  context: { userId: string; connectionId: string },
  keyring: KeyringConfig,
): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || !parts[0]?.startsWith('v')) {
    throw new AppError({
      message: 'Stored database credentials could not be decrypted.',
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      exposeMessage: false,
    });
  }

  const version = Number(parts[0].slice(1));
  if (!Number.isInteger(version) || version < 1) {
    throw new AppError({
      message: 'Stored database credentials have an invalid key version.',
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      exposeMessage: false,
    });
  }

  const key = resolveKey(version, keyring);
  if (!key) {
    throw new AppError({
      message: 'Encryption key version for stored credentials is unavailable.',
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      exposeMessage: false,
    });
  }

  try {
    const iv = Buffer.from(parts[1]!, 'base64');
    const authTag = Buffer.from(parts[2]!, 'base64');
    const ciphertext = Buffer.from(parts[3]!, 'base64');

    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new Error('Invalid nonce or authentication tag length.');
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAAD(buildAad(context.userId, context.connectionId));
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new AppError({
      message: 'Stored database credentials failed authentication or decryption.',
      statusCode: 500,
      code: ERROR_CODES.INTERNAL_ERROR,
      exposeMessage: false,
      cause: err,
    });
  }
}

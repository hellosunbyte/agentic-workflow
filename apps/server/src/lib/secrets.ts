import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PREFIX = 'v1';

/**
 * Encrypts secrets at rest (API keys in SQLite) with AES-256-GCM.
 *
 * The key comes from SECRETS_KEY when set (any string; hashed to 32 bytes), otherwise from
 * `<data dir>/secret.key`, created on first use with owner-only permissions. Losing that file
 * makes stored keys unreadable: members then fall back to an error asking you to re-enter them.
 */
export class Secrets {
  private key: Buffer | null = null;

  constructor(private source: { secretsKey?: string; keyFile?: string }) {}

  private getKey(): Buffer {
    if (this.key) return this.key;
    const { secretsKey, keyFile } = this.source;
    if (secretsKey) {
      this.key = createHash('sha256').update(secretsKey).digest();
    } else if (keyFile) {
      if (!fs.existsSync(keyFile)) {
        fs.mkdirSync(path.dirname(keyFile), { recursive: true });
        // `wx` fails if another process created it in the meantime; then read theirs.
        try {
          fs.writeFileSync(keyFile, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      }
      const raw = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
      if (raw.length !== 32) throw new Error(`${keyFile} is not a valid secret key`);
      this.key = raw;
    } else {
      throw new Error('No secret key configured');
    }
    return this.key;
  }

  encrypt(plain: string): string {
    if (!plain) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getKey(), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [
      PREFIX,
      iv.toString('base64'),
      cipher.getAuthTag().toString('base64'),
      data.toString('base64'),
    ].join(':');
  }

  /** Throws when the value was encrypted with another key or was tampered with. */
  decrypt(stored: string): string {
    if (!stored) return '';
    const [prefix, iv, tag, data] = stored.split(':');
    if (prefix !== PREFIX || !iv || !tag || data === undefined) throw new Error('Unrecognised secret format');
    const decipher = createDecipheriv('aes-256-gcm', this.getKey(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }
}

export function keyHint(key: string): string {
  return key.length >= 8 ? key.slice(-4) : '';
}

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * The Gmail refresh token as stored: AES-256-GCM under `INBOX_TOKEN_KEY` with a random nonce per
 * write, laid out as nonce, tag, ciphertext. A copy of the database alone can't read the mail.
 */
export function encryptRefreshToken(token: string, key: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

/**
 * The stored refresh token, or null when it can't be read: a wrong key, changed bytes or a cut
 * value. Callers treat null as a disconnected Inbox. The reason is never reported, so nothing
 * about the token can end up in an error.
 */
export function decryptRefreshToken(stored: Buffer, key: Buffer): string | null {
  if (stored.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, stored.subarray(0, NONCE_BYTES));
    decipher.setAuthTag(stored.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(stored.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

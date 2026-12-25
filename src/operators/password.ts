import argon2 from "argon2";

/**
 * Cost settings for argon2id. Left unset, the library's recommended defaults apply. Either way
 * the settings are encoded in the hash, so verifying never needs them.
 */
export type PasswordHashing = { memoryCost?: number; timeCost?: number; parallelism?: number };

/** The one password rule: 12 to 128 Unicode code points after NFC normalisation. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function passwordLengthOk(password: string): boolean {
  const length = [...password.normalize("NFC")].length;
  return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
}

export function hashPassword(password: string, hashing: PasswordHashing = {}): Promise<string> {
  return argon2.hash(password.normalize("NFC"), { ...hashing, type: argon2.argon2id });
}

/** Constant-time check through the library, using the settings encoded in the hash. */
export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password.normalize("NFC"));
}

import type { PasswordHashing } from "./password";

/** Low argon2id costs that keep tests fast. Never used outside tests. */
export const TEST_PASSWORD_HASHING: PasswordHashing = { memoryCost: 1024, timeCost: 1, parallelism: 1 };

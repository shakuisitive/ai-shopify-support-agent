import { errorName } from "../shared/error-name";

/**
 * Runs a job's work. On a throw it logs `label` with the error's class only and fails the job with a
 * bare error naming `label`: pg-boss stores a failed job's error, and the original's message may
 * quote a customer's words, an address or a query value.
 */
export async function withoutDetails(label: string, log: (line: string) => void, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    log(`${label}: failed (${errorName(error)})`);
    // eslint-disable-next-line preserve-caught-error -- the original's message may quote a customer's words
    throw new Error(`${label} failed`);
  }
}

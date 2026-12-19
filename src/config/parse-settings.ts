import type { z } from "zod";
import { EnvError } from "./env";

/**
 * Reads only the schema's own keys, treats empty strings as unset, and throws an
 * `EnvError` naming the bad variables, never their values.
 */
export function parseSettings<S extends z.ZodObject>(
  schema: S,
  source: Record<string, string | undefined>,
): z.output<S> {
  const cleaned: Record<string, string | undefined> = {};
  for (const key of Object.keys(schema.shape)) {
    const v = source[key];
    if (v !== undefined && v !== "") cleaned[key] = v;
  }
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const names = new Set(result.error.issues.map((i) => String(i.path[0])));
    throw new EnvError([...names]);
  }
  return result.data;
}

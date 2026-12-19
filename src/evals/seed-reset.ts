/**
 * The `seed:reset` operation: deletes every order carrying a definition order's seed tag from the
 * allowed dev store, so a demo starts from an empty seed. Touches no other order: the seed client
 * refuses to delete one without a `seed:` tag.
 */
import { StoreError } from "../store/errors";
import { seedTag, type SeedDeps } from "./seed";

export type ResetDeps = Pick<SeedDeps, "definition" | "log"> & {
  client: Pick<SeedDeps["client"], "findBySeedTag" | "orderDelete">;
};

export interface ResetResult {
  /** The orders deleted, in definition order. */
  deleted: { key: string; name: string }[];
}

/**
 * Deletes the orders under each definition key's seed tag, every one of them if there are several.
 * The first failed delete stops the reset with the order named and nothing retried; a delete Shopify
 * refuses would need the order closed and untagged instead, which this reset does not do.
 */
export async function resetSeed(deps: ResetDeps): Promise<ResetResult> {
  const deleted: ResetResult["deleted"] = [];
  for (const { key } of deps.definition.orders) {
    for (const ref of await deps.client.findBySeedTag(seedTag(key))) {
      try {
        await deps.client.orderDelete(ref.id);
      } catch (e) {
        const why = e instanceof StoreError ? e.detail.kind : "refused";
        deps.log(`${key} ${ref.name}: delete failed (${why}), stopping`);
        throw new Error(`${key} ${ref.name}: delete failed (${why})`, { cause: e });
      }
      deps.log(`deleted ${key} ${ref.name}`);
      deleted.push({ key, name: ref.name });
    }
  }
  return { deleted };
}

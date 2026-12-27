import { EnvError } from "../config/env.js";
import { assertModelPriced, type PriceTable, UnknownModelError } from "../config/prices.js";

/** The configured model has no price, so no Run's cost could be worked out. */
export class UnpricedModelError extends EnvError {
  constructor() {
    super(["MODEL_ID"]);
    this.name = "UnpricedModelError";
    this.message = "MODEL_ID has no price in the price table";
  }
}

/** Throws `UnpricedModelError`, naming `MODEL_ID`, when the table has no price for the configured model. */
export function assertConfiguredModelPriced(table: PriceTable, modelId: string): void {
  try {
    assertModelPriced(table, modelId);
  } catch (error) {
    if (error instanceof UnknownModelError) throw new UnpricedModelError();
    throw error;
  }
}

import type { ReactNode } from "react";
import { requireOperator } from "../../src/operators/require-operator";

/** Every signed-in page draws the workspace itself; the layout only refuses signed-out visitors. */
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  await requireOperator();
  return children;
}

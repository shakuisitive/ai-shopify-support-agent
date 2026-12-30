import type { Cost } from "../src/shared/cost";

/** A printed cost with its exact micro-dollar amount on hover. */
export function CostText({ cost, className }: { cost: Cost; className?: string }) {
  return (
    <span title={cost.title} className={className}>
      {cost.text}
    </span>
  );
}

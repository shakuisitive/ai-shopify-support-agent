import { requireOperator } from "../../src/operators/require-operator";

export default async function HomePage() {
  const { operator } = await requireOperator();

  return (
    <div className="flex h-full items-center justify-center p-6">
      <p className="text-sm text-slate-500">
        Signed in as {operator.name}. The Inbox arrives with the next module.
      </p>
    </div>
  );
}

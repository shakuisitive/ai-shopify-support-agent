import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const TABS = [
  { value: "order", label: "Order" },
  { value: "tracking", label: "Tracking" },
  { value: "policy", label: "Policy" },
  { value: "checks", label: "Checks" },
] as const;

/** The facts the agent used, beside the conversation. Every tab is empty until agent runs exist. */
export function EvidenceTabs() {
  return (
    <Tabs defaultValue="order" className="rounded-xl border border-slate-200">
      <TabsList aria-label="What the agent used">
        {TABS.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {TABS.map((tab) => (
        <TabsContent key={tab.value} value={tab.value}>
          <p className="text-sm text-slate-500">No agent run yet</p>
        </TabsContent>
      ))}
    </Tabs>
  );
}

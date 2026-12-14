/**
 * Shared orders definition. PLACEHOLDER: the Evals and backtest module fills
 * this in. Same import path, one copy only.
 */
export interface SharedOrder {
  id: string;
  name: string;
  email: string;
  customerFirstName: string;
  /** Age at the fake store's fixed `now`. */
  processedDaysAgo: number;
  currency: string;
  lineItems: { id: string; title: string; quantity: number }[];
  total: string;
  totalRefunded: string;
}

export const sharedOrders: SharedOrder[] = [
  {
    id: "gid://shopify/Order/1001",
    name: "#1001",
    email: "alex.example@example.com",
    customerFirstName: "Alex",
    processedDaysAgo: 5,
    currency: "USD",
    lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1 }],
    total: "24.0",
    totalRefunded: "0.0",
  },
  {
    id: "gid://shopify/Order/1002",
    name: "#1002",
    email: "sam.example@example.com",
    customerFirstName: "Sam",
    processedDaysAgo: 20,
    currency: "USD",
    lineItems: [{ id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 2 }],
    total: "36.0",
    totalRefunded: "0.0",
  },
];

import type { SharedOrder } from "../../evals/orders";

/** Two plain test-only orders, #1001 and #1002, for tests that pass them to the fake store as extra orders. */
export const placeholderOrders: SharedOrder[] = [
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

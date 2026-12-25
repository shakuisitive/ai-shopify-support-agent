import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } } },
  // unauthorized() lets requireOperator() refuse route handlers and server actions with a 401.
  // Server actions keep the framework's Origin check: don't add serverActions.allowedOrigins.
  experimental: { authInterrupts: true },
};
export default config;

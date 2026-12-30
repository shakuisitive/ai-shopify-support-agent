import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  // Markdown is imported as its text: the Store policy is bundled into the server code, as the
  // standalone output keeps no file beside it to read.
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] }, "*.md": { type: "raw" } } },
  // unauthorized() lets requireOperator() refuse route handlers and server actions with a 401.
  // Server actions keep the framework's Origin check: don't add serverActions.allowedOrigins.
  experimental: { authInterrupts: true },
};
export default config;

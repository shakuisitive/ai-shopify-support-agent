import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } } },
};
export default config;

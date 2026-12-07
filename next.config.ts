import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  // pdfkit reads its font metrics from its own folder at run time.
  serverExternalPackages: ["pdfkit"],
  partialPrefetching: true,
  experimental: {
    // Bank statement files (up to 1 MB of CSV text) are sent through a server action.
    serverActions: { bodySizeLimit: "2mb" },
  },
  turbopack: {
    root: path.resolve(__dirname),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

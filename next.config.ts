import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Invoice uploads go through a server action (spec 002, ADR 0004). The default is 1 MB; files may be 4 MiB,
    // plus the form's own overhead. Stays under the roughly 4.5 MB request cap of the free hosting tiers.
    serverActions: { bodySizeLimit: "4.5mb" },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

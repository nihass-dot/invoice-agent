import type { NextConfig } from "next";
import { contentSecurityPolicy } from "./src/lib/content-security-policy";

const nextConfig: NextConfig = {
  /* config options here */
  // A server with only the files it needs, for the container image (spec 006).
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  // No other site may frame the app, no file is read as another type, and pages load only what this site serves.
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy({ development: process.env.NODE_ENV === "development" }) },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ],
    },
    // These addresses hold, or lead to, a secret, so other sites get no referrer. Listed last: the later rule wins.
    // The two pages have a form: with "no-referrer" a form sent before the script has loaded has no origin and is refused.
    ...["/invite/:token", "/auth/confirm"].map((source) => ({
      source,
      headers: [{ key: "Referrer-Policy", value: "same-origin" }],
    })),
    { source: "/:orgSlug/invoices/:invoiceId/download", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
  ],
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

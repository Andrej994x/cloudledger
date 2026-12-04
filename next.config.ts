import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  // Cache Components is intentionally not enabled: nearly every application route is
  // per-user and authorization-dependent. Public marketing pages are statically rendered.
  poweredByHeader: false,
  reactStrictMode: true,
  // Loaded from node_modules at runtime instead of bundled: @azure/identity's optional
  // interactive-browser dependencies reference OS binaries that the bundler cannot trace.
  serverExternalPackages: ["@azure/identity"],
  logging: {
    // Development logs Server Function arguments by default. Several actions receive
    // secrets (cloud client secrets, passwords), which must never reach a log.
    serverFunctions: false,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;

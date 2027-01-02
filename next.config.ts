import type { NextConfig } from "next";

/**
 * Headers for every response (docs/SECURITY.md#security-headers). Pages also get a per-request
 * nonce Content-Security-Policy from src/proxy.ts, which additionally marks authenticated and
 * authentication pages `no-store` and token-bearing URLs `Referrer-Policy: no-referrer`.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Browsers ignore HSTS over plain HTTP (local development); in production it pins HTTPS for
  // two years. Not "preload": submitting the domain to the preload list is an operator choice.
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

/** JSON API responses: never rendered as documents, never cached. */
const apiHeaders = [
  { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
  { key: "Cache-Control", value: "no-store" },
];

const nextConfig: NextConfig = {
  // Cache Components is intentionally not enabled: nearly every application route is
  // per-user and authorization-dependent. Public marketing pages are statically rendered.
  poweredByHeader: false,
  // `next dev` answers as localhost. Opened at 127.0.0.1, which the documentation and the sign-in
  // links use, it would refuse the page its connection for updates, and no form would become
  // usable. Development only; a production server does not read it.
  allowedDevOrigins: ["127.0.0.1"],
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
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path*", headers: apiHeaders },
    ];
  },
};

export default nextConfig;

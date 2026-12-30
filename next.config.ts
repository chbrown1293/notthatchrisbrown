import type { NextConfig } from "next";

const privateHeaders = [
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  // AI-written dashboard pages live in srcdoc frames. This stops them from
  // navigating to another site, which is the one way out their own policy can't block.
  { key: "Content-Security-Policy", value: "frame-src 'none'" },
];

const nextConfig: NextConfig = {
  // CSV uploads go through a server action; the default limit is 1 MB.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  headers: async () => [
    { source: "/finance/:path*", headers: privateHeaders },
    { source: "/api/finance/:path*", headers: privateHeaders },
  ],
};

export default nextConfig;

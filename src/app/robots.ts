import type { MetadataRoute } from "next";
import { appUrl } from "@/lib/env/public";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Authenticated and transactional surfaces are never useful in search results.
      disallow: ["/app", "/api", "/auth", "/invite", "/onboarding"],
    },
    sitemap: `${appUrl()}/sitemap.xml`,
  };
}

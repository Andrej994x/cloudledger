import type { MetadataRoute } from "next";
import { appUrl } from "@/lib/env/public";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = appUrl();
  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/demo`, changeFrequency: "weekly", priority: 0.9 },
    { url: `${base}/security`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${base}/signup`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/login`, changeFrequency: "monthly", priority: 0.3 },
  ];
}

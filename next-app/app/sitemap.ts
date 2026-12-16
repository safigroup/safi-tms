import type { MetadataRoute } from "next";
import { liveQuotePages } from "@/lib/quotes/public";

// For search engines: the landing page and every live public quote page
// with its routes, each in English and French (?lang=fr). Rebuilt hourly.
export const revalidate = 3600;

const BASE = "https://safitms.com";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = await liveQuotePages().catch(() => []);
  const entry = (path: string, priority: number): MetadataRoute.Sitemap[number] => ({
    url: `${BASE}${path}`,
    changeFrequency: "weekly",
    priority,
    alternates: { languages: { en: `${BASE}${path}`, fr: `${BASE}${path}${path.includes("?") ? "&" : "?"}lang=fr` } },
  });
  return [
    entry("/", 1),
    ...pages.flatMap((p) => [entry(`/q/${p.slug}`, 0.8), ...p.routes.map((r) => entry(`/q/${p.slug}/${r}`, 0.7))]),
  ];
}

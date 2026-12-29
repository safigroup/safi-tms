import type { MetadataRoute } from "next";

// Search engines may read the public pages (the landing page and the
// quote pages); everything else needs a sign-in anyway.
export default function robots(): MetadataRoute.Robots {
  return {
    // Tracking links (/t/) are private to whoever was sent one.
    rules: { userAgent: "*", allow: ["/", "/q/"], disallow: ["/api/", "/t/"] },
    sitemap: "https://safitms.com/sitemap.xml",
  };
}

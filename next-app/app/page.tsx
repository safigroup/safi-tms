import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { Landing } from "./_landing/Landing";
import { COPY, LANG_COOKIE, type Lang } from "./_landing/copy";

// ?lang= in the link wins (the sitemap's French version is /?lang=fr), then
// the visitor's own choice; otherwise French-first browsers (the DRC
// market) get French straight away, everyone else English.
async function resolveLang(param?: string | string[]): Promise<Lang> {
  if (param === "en" || param === "fr") return param;
  const stored = (await cookies()).get(LANG_COOKIE)?.value;
  if (stored === "en" || stored === "fr") return stored;
  const accept = (await headers()).get("accept-language") ?? "";
  return accept.trim().toLowerCase().startsWith("fr") ? "fr" : "en";
}

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const lang = await resolveLang((await searchParams).lang);
  const { title, description } = COPY[lang].meta;
  return {
    title,
    description,
    alternates: { canonical: lang === "fr" ? "/?lang=fr" : "/", languages: { en: "/", fr: "/?lang=fr", "x-default": "/" } },
    openGraph: {
      title,
      description,
      url: "/",
      siteName: "Safi TMS",
      type: "website",
      locale: lang === "fr" ? "fr_FR" : "en_GB",
      alternateLocale: lang === "fr" ? "en_GB" : "fr_FR",
    },
    twitter: { card: "summary_large_image", title, description },
  };
}

// Public landing page for signed-out visitors. Signed-in users never see
// it -- "/" has always been their way into the app, so it still sends
// them straight to the Overview.
export default async function HomePage({ searchParams }: Props) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/overview");

  return <Landing initialLang={await resolveLang((await searchParams).lang)} year={new Date().getFullYear()} />;
}

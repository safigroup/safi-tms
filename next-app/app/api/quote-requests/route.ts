import { after, NextResponse } from "next/server";
import { notifyQuoteRequest } from "@/lib/quotes/notify";
import { createQuoteRequest, type QuoteRequestInput } from "@/lib/quotes/requests";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PACKINGS = new Set(["container_40", "container_20", "loose"]);

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

// Public and unauthenticated: a public route page's quote request form
// (app/q/[org]/[route]). Errors are short codes so the form can say them
// in the visitor's language (lib/quotes/copy.ts).
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "failed" }, { status: 400 });
  }
  // Honeypot: a field people never see, answered like a real request so a
  // bot learns nothing.
  if (text(body.website, 200)) {
    return NextResponse.json({ ok: true, ref: "QR-0000" });
  }

  const page = text(body.page, 60);
  const route = text(body.route, 120);
  if (!page || !route || !SLUG.test(page) || !SLUG.test(route)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const cargo = text(body.cargo, 200);
  const name = text(body.name, 120);
  const phone = text(body.phone, 40);
  const email = text(body.email, 254);
  if (!cargo) return NextResponse.json({ error: "cargo_required" }, { status: 400 });
  if (!name) return NextResponse.json({ error: "name_required" }, { status: 400 });
  if (!phone) return NextResponse.json({ error: "phone_required" }, { status: 400 });
  if (phone.replace(/\D/g, "").length < 7) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });
  if (email && !EMAIL_RE.test(email)) return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  const weightRaw = body.weightT === "" || body.weightT === null || body.weightT === undefined ? null : Number(body.weightT);
  if (weightRaw !== null && (!Number.isFinite(weightRaw) || weightRaw <= 0 || weightRaw > 100)) {
    return NextResponse.json({ error: "invalid_weight" }, { status: 400 });
  }
  const packing = typeof body.packing === "string" && PACKINGS.has(body.packing) ? body.packing : "container_40";
  const readyOn = typeof body.readyOn === "string" && DATE.test(body.readyOn) ? body.readyOn : null;

  const input: QuoteRequestInput = {
    page,
    route,
    cargo,
    packing: packing as QuoteRequestInput["packing"],
    weightT: weightRaw === null ? null : Math.round(weightRaw * 100) / 100,
    readyOn,
    name,
    company: text(body.company, 160),
    phone,
    email,
    message: text(body.message, 2000),
    lang: body.lang === "fr" ? "fr" : "en",
    source: text(body.source, 200),
  };
  const result = await createQuoteRequest(
    input,
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown",
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.reason },
      { status: result.reason === "rate_limited" ? 429 : result.reason === "not_found" ? 404 : 500 },
    );
  }
  // After the response, so the visitor never waits on the email.
  after(() => notifyQuoteRequest(input, result.saved, new URL(request.url).origin));
  return NextResponse.json({ ok: true, ref: result.saved.ref });
}

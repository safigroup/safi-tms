import { NextResponse } from "next/server";
import { podFileUrl } from "@/lib/tracking/public";

// The signed POD from a tracking page: a minute-long link to the file, when
// the link shows it and is still open; otherwise back to the page.
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = await podFileUrl(token);
  if (!url) return NextResponse.redirect(new URL(`/t/${encodeURIComponent(token)}`, request.url));
  return NextResponse.redirect(url);
}

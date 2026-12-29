import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_OVERRIDE_RECORDS, CAN_WRITE_NOTES } from "@/lib/auth/permissions";

// A trip's notes (the Board's Notes tab): short updates with who wrote
// them and when, newest first. GET lists them; POST { body } adds one.
const MAX = 1000;

type NoteRow = { id: string; body: string; created_by: string | null; created_at: string; shared: boolean };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  const { id } = await params;
  const [{ data: trip }, { data: rows, error }] = await Promise.all([
    ctx.admin.from("trips").select("id").eq("id", id).eq("org_id", ctx.orgId).maybeSingle(),
    ctx.admin
      .from("trip_notes")
      .select("id, body, created_by, created_at, shared")
      .eq("trip_id", id)
      .eq("org_id", ctx.orgId)
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  if (!trip) {
    return NextResponse.json({ error: "trip not found" }, { status: 404 });
  }
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const notes = (rows ?? []) as NoteRow[];
  const emailById = new Map<string, string>();
  await Promise.all(
    [...new Set(notes.map((n) => n.created_by).filter((u): u is string => !!u))].map(async (uid) => {
      const { data } = await ctx.admin.auth.admin.getUserById(uid);
      if (data.user?.email) emailById.set(uid, data.user.email);
    }),
  );
  const canWrite = CAN_WRITE_NOTES.has(ctx.role);
  const canRemoveAny = canWrite && CAN_OVERRIDE_RECORDS.has(ctx.role);
  return NextResponse.json({
    canWrite,
    notes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      at: n.created_at,
      // Shown on the trip's tracking link.
      shared: n.shared,
      by: (n.created_by && emailById.get(n.created_by)) || null,
      canRemove: canRemoveAny || (canWrite && !!n.created_by && n.created_by === ctx.userId),
    })),
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_WRITE_NOTES.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "Write the note first." }, { status: 400 });
  }
  if (text.length > MAX) {
    return NextResponse.json({ error: `A note can be at most ${MAX} characters.` }, { status: 400 });
  }
  const { data: trip } = await ctx.admin.from("trips").select("id").eq("id", id).eq("org_id", ctx.orgId).maybeSingle();
  if (!trip) {
    return NextResponse.json({ error: "trip not found" }, { status: 404 });
  }
  const { data, error } = await ctx.admin
    .from("trip_notes")
    .insert({ org_id: ctx.orgId, trip_id: id, body: text, created_by: ctx.userId, shared: body?.shared === true })
    .select("id, created_at")
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true, id: data.id, at: data.created_at });
}

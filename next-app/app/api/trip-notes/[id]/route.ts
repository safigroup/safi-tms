import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_OVERRIDE_RECORDS, CAN_WRITE_NOTES } from "@/lib/auth/permissions";

// PATCH { shared }: whether the note shows on the trip's tracking link --
// whoever wrote it, or an owner or admin. DELETE removes it, the same.
async function own(id: string) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) return { error: NextResponse.json({ error: ctx.reason }, { status: ctx.status }) } as const;
  if (!CAN_WRITE_NOTES.has(ctx.role)) return { error: NextResponse.json({ error: "not permitted" }, { status: 403 }) } as const;
  const { data: note } = await ctx.admin.from("trip_notes").select("id, created_by").eq("id", id).eq("org_id", ctx.orgId).maybeSingle();
  if (!note) return { error: NextResponse.json({ error: "note not found" }, { status: 404 }) } as const;
  if (note.created_by !== ctx.userId && !CAN_OVERRIDE_RECORDS.has(ctx.role)) {
    return { error: NextResponse.json({ error: "Only whoever wrote a note, or an owner or admin, can change it." }, { status: 403 }) } as const;
  }
  return { ctx } as const;
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const o = await own(id);
  if ("error" in o) return o.error;
  const body = await request.json().catch(() => null);
  if (typeof body?.shared !== "boolean") {
    return NextResponse.json({ error: "Say whether the note is shared." }, { status: 400 });
  }
  const { error } = await o.ctx.admin.from("trip_notes").update({ shared: body.shared }).eq("id", id).eq("org_id", o.ctx.orgId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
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
  const { data: note } = await ctx.admin
    .from("trip_notes")
    .select("id, created_by")
    .eq("id", id)
    .eq("org_id", ctx.orgId)
    .maybeSingle();
  if (!note) {
    return NextResponse.json({ error: "note not found" }, { status: 404 });
  }
  if (note.created_by !== ctx.userId && !CAN_OVERRIDE_RECORDS.has(ctx.role)) {
    return NextResponse.json({ error: "Only whoever wrote a note, or an owner or admin, can remove it." }, { status: 403 });
  }
  const { error } = await ctx.admin.from("trip_notes").delete().eq("id", id).eq("org_id", ctx.orgId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

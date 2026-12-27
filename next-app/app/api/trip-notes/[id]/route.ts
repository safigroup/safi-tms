import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_OVERRIDE_RECORDS, CAN_WRITE_NOTES } from "@/lib/auth/permissions";

// Removes a trip note: whoever wrote it, or an owner or admin.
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

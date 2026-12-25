import { NextResponse } from "next/server";
import { getAuthedOrgContext } from "@/lib/auth/getAuthedOrgContext";
import { CAN_MANAGE_TRIPS } from "@/lib/auth/permissions";

// A new trip, or the same job on several trucks (one trip each), through
// create_trips() in one transaction: one bad truck stops them all.
//
// Body: the job -- { customerId, routeId, revenue (per truck), commodity,
// tonnage and volumeCbm (per truck), loadDate, eta, borders, agentName,
// customerRef } -- and either rigs: [{ truckId, driverId, containerNo,
// sealNo }, ...] (1 to 20) or, for one truck, truckId / driverId /
// containerNo / sealNo. A truck with its driver makes the trip Allocated;
// otherwise it's Planned.
const MAX_TRUCKS = 20;

type Rig = { truck: string | null; driver: string | null; container: string | null; seal: string | null };

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export async function POST(request: Request) {
  const ctx = await getAuthedOrgContext();
  if (!ctx.ok) {
    return NextResponse.json({ error: ctx.reason }, { status: ctx.status });
  }
  if (!CAN_MANAGE_TRIPS.has(ctx.role)) {
    return NextResponse.json({ error: "not permitted" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Nothing to create." }, { status: 400 });
  }
  const { customerId, routeId, revenue } = body;

  if (!customerId || !routeId) {
    return NextResponse.json(
      { error: "Customer and route are both required." },
      { status: 400 },
    );
  }

  const rev = Number(revenue);
  if (!Number.isFinite(rev) || rev <= 0) {
    return NextResponse.json(
      { error: "Enter the agreed revenue." },
      { status: 400 },
    );
  }

  // Quantities are optional but, when given, a number of 0 or more.
  const quantity = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const tonnage = quantity(body.tonnage);
  const volumeCbm = quantity(body.volumeCbm);
  if ((tonnage !== null && !(tonnage >= 0)) || (volumeCbm !== null && !(volumeCbm >= 0))) {
    return NextResponse.json({ error: "Tonnage and volume must be numbers, 0 or more." }, { status: 400 });
  }

  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  if ((body.loadDate && !day(body.loadDate)) || (body.eta && !day(body.eta))) {
    return NextResponse.json({ error: "Dates must be YYYY-MM-DD." }, { status: 400 });
  }
  if (body.loadDate && body.eta && body.eta < body.loadDate) {
    return NextResponse.json({ error: "The planned ETA can't be before the planned load date." }, { status: 400 });
  }

  const customerRef = text(body.customerRef);
  if (customerRef && customerRef.length > 80) {
    return NextResponse.json({ error: "The customer's reference can be at most 80 characters." }, { status: 400 });
  }

  const asRig = (r: Record<string, unknown>): Rig => ({
    truck: text(r.truckId),
    driver: text(r.driverId),
    container: text(r.containerNo),
    seal: text(r.sealNo),
  });
  const rigs: Rig[] = Array.isArray(body.rigs) ? body.rigs.filter((r: unknown) => r && typeof r === "object").map(asRig) : [asRig(body)];
  if (!rigs.length || rigs.length > MAX_TRUCKS || (Array.isArray(body.rigs) && rigs.length !== body.rigs.length)) {
    return NextResponse.json({ error: `A job can have 1 to ${MAX_TRUCKS} trucks.` }, { status: 400 });
  }

  const { data, error } = await ctx.admin.rpc("create_trips", {
    p_org: ctx.orgId,
    p_customer: customerId,
    p_route: routeId,
    p_revenue: rev,
    p_rigs: rigs,
    p_commodity: text(body.commodity),
    p_tonnage: tonnage,
    p_load_date: body.loadDate || null,
    p_eta: body.eta || null,
    p_user: ctx.userId,
    p_borders: Array.isArray(body.borders) && body.borders.length ? body.borders : null,
    p_agent_name: text(body.agentName),
    p_volume_cbm: volumeCbm,
    p_customer_ref: customerRef,
  });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  const trips = ((data ?? []) as { id: string; trip_no: string }[]).map((t) => ({ id: t.id, tripNo: t.trip_no }));
  if (!trips.length) {
    return NextResponse.json({ error: "No trip was created." }, { status: 400 });
  }
  return NextResponse.json({ id: trips[0].id, tripNo: trips[0].tripNo, trips });
}

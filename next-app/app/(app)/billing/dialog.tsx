"use client";

import type { ComponentProps } from "react";
import { AppDialog } from "@/lib/components/Dialog";

// Billing's pop-ups (raise, an invoice, a customer's statement): the app's
// dialog (lib/components/Dialog.tsx), wide enough for the invoice beside
// its controls.
export function BillDialog(props: Omit<ComponentProps<typeof AppDialog>, "className">) {
  return <AppDialog {...props} className="bl-dialog" />;
}

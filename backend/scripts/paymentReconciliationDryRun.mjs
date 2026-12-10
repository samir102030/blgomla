import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { matchesPaymentAmount } from "../utils/paymentReconciliation.js";

const methods = new Set(["stripe", "paymob", "paymob_installment", "tabby", "tamara"]);
const family = method => method === "paymob_installment" ? "paymob" : method;

export function reconcileSnapshot({ orders, sessions, events }) {
  const byId = new Map(orders.map(order => [order.id, order]));
  const existing = new Set();
  const duplicateEvents = [];
  const flagged = [];
  for (const event of events) {
    const key = JSON.stringify([family(event.provider), event.eventId]);
    if (existing.has(key)) {
      duplicateEvents.push({ provider: event.provider, eventId: event.eventId });
      continue;
    }
    existing.add(key);
    if (event.status !== "captured") continue;
    const order = byId.get(event.orderId);
    const reasons = [];
    if (!order) reasons.push("order_missing");
    else {
      if (order.status === "cancelled") reasons.push("cancelled_order");
      if (family(order.method) !== family(event.provider)) reasons.push("method_mismatch");
      if (!matchesPaymentAmount(order.total, event.amountMinor, event.currency)) reasons.push("amount_or_currency_mismatch");
      if (family(order.method) === "paymob" && !(order.paymobOrderReferences ?? []).includes(String(event.providerOrderId))) {
        reasons.push("missing_provider_order_binding");
      }
      if (order.isPaid && order.paymentReference !== event.paymentReference) reasons.push("different_payment_already_recorded");
      if (!order.isPaid) reasons.push("capture_not_recorded");
    }
    if (reasons.length) flagged.push({ orderId: event.orderId, provider: event.provider, eventId: event.eventId, reasons });
  }
  return {
    existingSessions: sessions.map(({ id, orderId, provider, status }) => ({ id, orderId, provider, status })),
    pendingOrders: orders.filter(order => methods.has(order.method) && !order.isPaid && order.status !== "cancelled").map(order => order.id),
    cancelledOrders: orders.filter(order => methods.has(order.method) && order.status === "cancelled").map(order => order.id),
    missingProviderReferences: sessions.filter(session => {
      const order = byId.get(session.orderId);
      return !session.providerReference || !order ||
        (family(session.provider) === "paymob" && !(order.paymobOrderReferences ?? []).includes(String(session.providerReference)));
    }).map(({ id, orderId, provider }) => ({ id, orderId, provider })),
    duplicateEvents,
    capturesRequiringReview: flagged,
    writes: 0,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!path) throw new Error("Supply a redacted reconciliation snapshot JSON file");
  const snapshot = JSON.parse(await readFile(path, "utf8"));
  console.log(JSON.stringify(reconcileSnapshot(snapshot), null, 2));
}

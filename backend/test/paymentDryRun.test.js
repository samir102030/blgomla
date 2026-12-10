import assert from "node:assert/strict";
import test from "node:test";
import { reconcileSnapshot } from "../scripts/paymentReconciliationDryRun.mjs";

test("reconciliation dry run detects pre-RC3 bindings, cancelled captures and replays", () => {
  const captured = { provider: "paymob", eventId: "event-local", orderId: "old", status: "captured",
    amountMinor: 12500, currency: "EGP", providerOrderId: 42, paymentReference: "attempt-42" };
  const snapshot = {
    orders: [
      { id: "old", method: "paymob_installment", status: "pending", total: 125, isPaid: false },
      { id: "cancelled", method: "stripe", status: "cancelled", total: 125, isPaid: false },
      { id: "matched", method: "stripe", status: "confirmed", total: 125, isPaid: true, paymentReference: "recorded" },
    ],
    sessions: [{ id: "session-1", orderId: "old", provider: "paymob", status: "open", providerReference: 42 }],
    events: [captured, { ...captured },
      { ...captured, provider: "stripe", eventId: "event-s", orderId: "cancelled", currency: "USD" },
      { ...captured, provider: "stripe", eventId: "event-recorded", orderId: "matched", paymentReference: "recorded" }],
  };
  const saved = JSON.stringify(snapshot);
  const report = reconcileSnapshot(snapshot);
  assert.deepEqual(report.pendingOrders, ["old"]);
  assert.deepEqual(report.cancelledOrders, ["cancelled"]);
  assert.equal(report.missingProviderReferences.length, 1);
  assert.equal(report.duplicateEvents.length, 1);
  assert.equal(report.capturesRequiringReview.length, 2);
  assert.deepEqual(report.capturesRequiringReview[0].reasons, ["missing_provider_order_binding", "capture_not_recorded"]);
  assert(report.capturesRequiringReview[1].reasons.includes("amount_or_currency_mismatch"));
  assert.equal(report.writes, 0);
  assert.equal(JSON.stringify(snapshot), saved);
});

import { createHash } from "node:crypto";
import mongoose from "mongoose";
import Order from "../models/order.model.js";

const digest = value => createHash("sha256").update(value).digest("hex");
const attempts = () => mongoose.connection.db.collection("checkout_attempts");

export function checkoutAttempt(userId, key, body) {
  if (key === undefined) return null;
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) {
    throw Object.assign(new Error("Invalid checkout idempotency key"), { status: 400 });
  }
  const fingerprint = digest(JSON.stringify({
    items: (body.orderItems ?? []).map(item => [String(item.product).toLowerCase(), Number(item.quantity), Boolean(item.installation)]),
    bundles: (body.collectionItems ?? []).map(item => [String(item.collection).toLowerCase(), Number(item.quantity), Boolean(item.installation)]),
    address: String(body.shippingAddress).toLowerCase(),
    store: String(body.store).toLowerCase(),
    method: body.paymentMethod,
    coupon: body.couponCode ?? "",
    points: Math.max(0, Math.floor(Number(body.pointsToRedeem) || 0)),
  }));
  return { _id: digest(`${userId}:${key}`), fingerprint, orderId: new mongoose.Types.ObjectId() };
}

export async function replayCheckout(attempt, userId, res) {
  if (!attempt) return false;
  const saved = await attempts().findOne({ _id: attempt._id }, { readConcern: { level: "majority" } });
  if (!saved) return false;
  res.set("Cache-Control", "no-store");
  if (saved.fingerprint !== attempt.fingerprint) {
    res.status(409).json({ success: false, code: "CHECKOUT_KEY_CONFLICT", message: "This key belongs to a different checkout." });
    return true;
  }
  const order = await Order.findOne({ _id: saved.orderId, user: userId });
  if (!order) {
    res.status(410).json({ success: false, code: "CHECKOUT_ORDER_REMOVED", message: "The order for this checkout is no longer available." });
    return true;
  }
  res.status(200).json({ success: true, order, replayed: true, message: "Order already created" });
  return true;
}

export function claimCheckout(attempt, session) {
  return attempts().insertOne({ ...attempt, createdAt: new Date() }, { session });
}

export function mayRetryCheckout(error) {
  return [11000, 112, 244, 251].includes(error.code) ||
    error.hasErrorLabel?.("TransientTransactionError") ||
    error.hasErrorLabel?.("UnknownTransactionCommitResult");
}

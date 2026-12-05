import { createHmac } from "node:crypto";

export function signNileRelay(secret, timestamp, payload) {
  return createHmac("sha256", secret).update(timestamp + "." + payload).digest("hex");
}

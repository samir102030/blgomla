import { recordSocialInbound } from "./recordSocialInbound.js";
import { signNileRelay } from "./nileRelaySignature.js";

export const nileRelayEnabled = () => (process.env.NILE_RELAY_SECRET?.length ?? 0) >= 32;

export const handleInbound = async (event) => {
  if (!nileRelayEnabled() || !event.text?.trim() || !event.messageId || event.whatsappMediaId) {
    return recordSocialInbound(event);
  }
  const payload = JSON.stringify(event);
  const timestamp = String(Date.now());
  try {
    const response = await fetch("https://crm.belgmla.com/api/social/relay/nile", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(23_000),
      headers: {
        "content-type": "application/json",
        "x-nile-timestamp": timestamp, "x-nile-signature": signNileRelay(process.env.NILE_RELAY_SECRET, timestamp, payload),
      },
      body: payload,
    });
    if (response.ok) return { handled: true, kind: "relayed" };
    console.warn("[social] Nile relay unavailable", response.status);
  } catch {
    console.warn("[social] Nile relay unavailable");
  }
  return recordSocialInbound(event);
};
export default { handleInbound };

import SocialThread from "../models/socialThread.model.js";
import { markRead } from "./socialChannels.js";

export async function recordSocialInbound(event) {
  const { channel, externalId, messageId, accountId } = event;
  if (!channel || !externalId) return { skipped: "malformed event" };

  const text = String(event.text || "").trim();
  const photo = channel === "whatsapp" && /^\d{1,32}$/.test(event.whatsappMediaId);
  const caption = photo && typeof event.caption === "string" ? event.caption.trim() : "";
  const at = new Date();
  const thread = await SocialThread.findOneAndUpdate(
    { channel, externalId },
    { $setOnInsert: { channel, externalId } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
  const result = await SocialThread.updateOne(
    { _id: thread._id, ...(messageId && { seenMessageIds: { $ne: messageId } }) },
    {
      $set: {
        ...(accountId && { accountId }),
        ...(event.displayName && { displayName: event.displayName }),
        ...(event.phone && { phone: event.phone }),
        ...(text && { lang: /[\u0600-\u06ff]/.test(text) ? "ar" : "en" }),
      },
      $max: { lastInboundAt: at },
      $push: {
        history: { $each: [{
          role: "user", at,
          content: (photo ? caption || "[image]" : text || `[${event.attachmentType || "attachment"}]`).slice(0, 4000),
          ...(messageId && { platformMessageId: messageId }),
          ...(photo && { whatsappMediaId: event.whatsappMediaId, whatsappMediaAccountId: accountId }),
        }], $slice: -40 },
        ...(messageId && { seenMessageIds: { $each: [messageId], $slice: -50 } }),
      },
      $inc: { messageCount: 1 },
    },
  );
  if (!result.modifiedCount) return { skipped: "duplicate" };
  if (thread.status === "closed") {
    await SocialThread.updateOne(
      { _id: thread._id, status: "closed" },
      { $set: { status: "human" } },
    );
  }
  markRead(channel, messageId).catch(() => {});
  return { handled: true, kind: photo ? "image" : "recorded" };
}

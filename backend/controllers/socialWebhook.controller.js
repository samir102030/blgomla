import SocialThread from "../models/socialThread.model.js";
import connectDB from "../config/db.js";
import { handleInbound } from "../utils/socialInbox.js";
import { whatsappUsesOpenAI } from "../utils/supportBrain.js";
import {
  verifyMetaSignature,
  verifyRelaySignature,
  runAfterResponse,
  channelReady,
} from "../utils/socialChannels.js";

/**
 * The door the platforms knock on.
 *
 * Three rules run this file and they are all about time or trust.
 *
 * Trust: nothing is acted on before the signature checks out. This URL is
 * public by necessity, and an unsigned POST that reached `handleInbound`
 * would let a stranger make our assistant say things on our number.
 *
 * Time: Meta wants a 200 within twenty seconds and redelivers what it did not
 * get one for. Answering inside that window is comfortable — a catalogue
 * search and a send take two or three seconds — so the Meta path finishes the
 * work and then acknowledges. Deferring it past the response, which is what
 * `runAfterResponse` is for, only holds on a host that keeps running after the
 * body is flushed; see the note on `receiveMeta` for what that cost us.
 *
 * And order: one webhook can carry several messages from several people.
 * They are handled one at a time, because two replies to the same person
 * written concurrently race each other into the same thread document.
 */

/**
 * How long we are willing to spend answering before acknowledging anyway.
 * Meta's ceiling is twenty seconds; this leaves room for the round trip.
 */
const ACK_DEADLINE_MS = 15000;

/* ─────────────────────────────── verification ─────────────────────────────── */

/**
 * Meta calls this once, when the webhook is first saved in the app dashboard,
 * and expects the challenge echoed back as bare text.
 */
export const verify = (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token && (token === process.env.META_VERIFY_TOKEN || token === process.env.WHATSAPP_VERIFY_TOKEN)) {
    return res.status(200).type("text/plain").send(String(challenge));
  }
  console.warn("[social] webhook verification refused");
  return res.sendStatus(403);
};

/* ──────────────────────────────── parsing ──────────────────────────────── */

const textOf = (message) => {
  if (!message) return "";
  // WhatsApp
  if (message.text?.body) return message.text.body;
  if (message.button?.text) return message.button.text;
  if (message.interactive?.button_reply?.title) return message.interactive.button_reply.title;
  if (message.interactive?.list_reply?.title) return message.interactive.list_reply.title;
  // Messenger / Instagram
  if (typeof message.text === "string") return message.text;
  return "";
};

const attachmentTypeOf = (message) => {
  if (!message) return "";
  if (message.type && message.type !== "text") return message.type;
  const first = message.attachments?.[0];
  if (first?.type) return first.type;
  return "";
};

/** WhatsApp: entry[].changes[].value */
const readWhatsApp = (body) => {
  const events = [];
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      // `statuses` is delivery/read receipts for messages we sent. Not a
      // message, and answering one would be a loop.
      if (!Array.isArray(value.messages)) continue;

      const accountId = value.metadata?.phone_number_id || "";
      const nameOf = (waId) =>
        (value.contacts || []).find((c) => c.wa_id === waId)?.profile?.name || "";

      for (const message of value.messages) {
        const photo = message.type === "image" ? message.image
          : message.type === "document" && ["image/jpeg", "image/png"].includes(message.document?.mime_type)
            ? message.document : null;
        events.push({
          channel: "whatsapp",
          externalId: message.from,
          accountId,
          messageId: message.id,
          text: textOf(message),
          attachmentType: textOf(message) ? "" : attachmentTypeOf(message),
          ...(photo && { whatsappMediaId: photo.id, caption: photo.caption }),
          displayName: nameOf(message.from),
          // On WhatsApp the id *is* the phone number, which is the one channel
          // where we can call the customer back without asking.
          phone: message.from,
        });
      }
    }
  }
  return events;
};

/** Instagram and Messenger: entry[].messaging[] */
const readMessaging = (body, channel) => {
  const events = [];
  for (const entry of body.entry || []) {
    const inbox = entry.messaging || entry.standby || [];
    for (const item of inbox) {
      const message = item.message;
      if (!message) continue;

      // Our own outgoing message, echoed back to us. Answering it is how a
      // bot ends up talking to itself in a customer's inbox.
      if (message.is_echo) continue;
      if (message.is_deleted) continue;

      const text = textOf(message);
      events.push({
        channel,
        externalId: item.sender?.id,
        accountId: item.recipient?.id || entry.id || "",
        messageId: message.mid,
        text,
        attachmentType: text ? "" : attachmentTypeOf(message),
      });
    }
  }
  return events;
};

const parseMeta = (body) => {
  switch (body?.object) {
    case "whatsapp_business_account":
      return readWhatsApp(body);
    case "instagram":
      return readMessaging(body, "instagram");
    case "page":
      return readMessaging(body, "messenger");
    default:
      return [];
  }
};

/* ─────────────────────────────── receiving ─────────────────────────────── */

const drain = async (events) => {
  await connectDB();
  for (const event of events) {
    if (!event.externalId) continue;
    try {
      if (event.channel === "whatsapp") console.info("[social] WhatsApp inbound accepted");
      const outcome = await handleInbound(event);
      if (event.channel === "whatsapp") {
        console.info("[social] WhatsApp inbound outcome:", outcome?.kind || outcome?.skipped || "unknown");
      }
    } catch (error) {
      // One bad conversation must not take the rest of the batch with it.
      console.error(
        `[social] ${event.channel}/${event.externalId} failed:`,
        error.message
      );
    }
  }
};

/**
 * WhatsApp, Instagram and Messenger all arrive here: one Meta app, one
 * webhook URL, three `object` values.
 */
const updateWhatsAppDelivery = async (entry) => {
  const changes = (entry || []).flatMap((item) => item.changes || []);
  const updates = changes.flatMap(({ value }) => (value?.statuses || []).flatMap((status) => {
    const predecessors = { sent: ["accepted"], delivered: ["accepted", "sent"], read: ["accepted", "sent", "delivered"], failed: ["accepted", "sent"] }[status.status];
    if (!predecessors || !status.id || !value.metadata?.phone_number_id) return [];
    const deliveryError = Number(status.errors?.[0]?.code);
    return [{
      updateOne: {
        filter: { channel: "whatsapp", accountId: value.metadata.phone_number_id, history: { $elemMatch: { platformMessageId: status.id, delivery: { $in: predecessors } } } },
        update: { $set: { "history.$.delivery": status.status, ...(Number.isFinite(deliveryError) && { "history.$.deliveryError": deliveryError }) } },
        timestamps: false,
      },
    }];
  }));
  if (!updates.length) return;
  await connectDB();
  await SocialThread.bulkWrite(updates, { ordered: false });
};

export const receiveMeta = async (req, res) => {
  const signature = req.get("x-hub-signature-256");
  const object = req.body?.object;
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  const isWhatsApp = object === "whatsapp_business_account";
  const isSocialMessaging = object === "page" || object === "instagram";
  const legacyValid = (!isWhatsApp || !appSecret) && verifyMetaSignature(req.rawBody, signature);
  const appValid = Boolean(appSecret) && (isWhatsApp || isSocialMessaging)
    && verifyMetaSignature(req.rawBody, signature, appSecret);
  const valid = legacyValid || appValid;
  if (!valid) {
    console.warn("[social] rejected a webhook with a bad signature");
    return res.sendStatus(403);
  }

  if (isWhatsApp && req.body.entry?.some((entry) => entry.changes?.some((change) => change.value?.statuses?.length))) {
    runAfterResponse(() => updateWhatsAppDelivery(req.body.entry)).catch((error) => console.error("[social] delivery update failed", error.name));
  }
  const events = parseMeta(req.body);

  // A receipt-only webhook left unacknowledged is redelivered for hours, and
  // there is nothing to answer, so acknowledge it and stop.
  if (!events.length) return res.sendStatus(200);

  // Keep the drain alive on Vercel if a model or catalogue lookup outlasts
  // the acknowledgement deadline. On other hosts still wait up to the deadline.
  const work = runAfterResponse(() => drain(events));
  let timer;
  try {
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          console.warn("[social] reply processing continued past webhook deadline");
          resolve();
        }, ACK_DEADLINE_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }

  res.sendStatus(200);
};

/**
 * TikTok, through whichever Messaging Partner holds the inbox.
 *
 * TikTok publishes no direct-message endpoint an ordinary business can call,
 * so this is not Meta's shape and never will be. The partner posts us a flat
 * `{ userId, text, messageId }` and takes our reply back out through
 * TIKTOK_RELAY_URL. Keeping that contract this thin is the point: the day
 * TikTok opens the API, or the partner is swapped, this file is the only one
 * that changes.
 */
export const receiveTikTok = async (req, res) => {
  if (!verifyRelaySignature(req.rawBody, req.get("x-relay-signature"))) {
    console.warn("[social] rejected a TikTok relay call with a bad signature");
    return res.sendStatus(403);
  }

  const payload = req.body || {};
  const event = {
    channel: "tiktok",
    externalId: String(payload.userId || payload.sender_id || "").trim(),
    messageId: String(payload.messageId || payload.message_id || "").trim(),
    text: String(payload.text || payload.message || "").trim(),
    displayName: String(payload.displayName || payload.username || "").trim(),
  };

  res.sendStatus(200);

  if (event.externalId) runAfterResponse(() => drain([event]));
};

/**
 * Which channels are actually wired up. Read by the admin dashboard, and by
 * whoever is trying to work out why Instagram is quiet — it answers "the
 * token is missing" without anyone having to read the deploy's env vars.
 */
export const status = (req, res) => {
  const defaultBrain = process.env.ANTHROPIC_API_KEY ? "claude" : process.env.GEMINI_API_KEY ? "gemini" : "rules";
  res.json({
    success: true,
    /*
      Which brain is actually answering, not merely whether one is configured.
      "rules" here is the whole explanation for a reply that reads like a
      keyword match, and it was costing an afternoon to work that out by
      staring at replies.
    */
    model: !!process.env.ANTHROPIC_API_KEY || !!process.env.GEMINI_API_KEY,
    brain: defaultBrain,
    whatsappBrain: whatsappUsesOpenAI() ? "openai" : defaultBrain,
    signing: !!process.env.META_APP_SECRET,
    channels: {
      whatsapp: channelReady("whatsapp"),
      instagram: channelReady("instagram"),
      messenger: channelReady("messenger"),
      tiktok: channelReady("tiktok"),
    },
  });
};

export default { verify, receiveMeta, receiveTikTok, status };

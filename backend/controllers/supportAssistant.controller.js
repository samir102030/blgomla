import Message from "../models/message.model.js";
import { getOrCreateGeneralConversation } from "../utils/supportConversation.js";

/** E.164 without the "+", the way wa.me wants it. */
const WHATSAPP_NUMBER = (process.env.SUPPORT_WHATSAPP || "201125210210").replace(/\D/g, "");

/** wa.me refuses very long links, and nobody reads a wall of text anyway. */
const TRANSCRIPT_LIMIT = 1200;

const asLang = (value) => (String(value).toLowerCase().startsWith("ar") ? "ar" : "en");

export const ask = (_req, res) => res.status(410).json({
  success: false, code: "LEGACY_ASSISTANT_DISABLED",
});

/**
 * Hand the conversation to a person.
 *
 * The point of the hand-off is that the customer does not start again. What
 * they already said goes with them: into the WhatsApp draft they land on, and
 * — when there is an account to file it against — into the same support thread
 * the team already reads in the dashboard, so whichever channel someone picks
 * it up on, the other one has it too.
 */
export const handoff = async (req, res) => {
  try {
    const lang = asLang(req.body?.lang || "ar");
    const turns = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];

    const who = req.user?.name || (lang === "ar" ? "زائر" : "Visitor");
    const header =
      lang === "ar"
        ? `مرحباً، أنا ${who}. كنت بتكلم مع المساعد على الموقع ومحتاج حد من الفريق.`
        : `Hello, this is ${who}. I was talking to the assistant on the site and need someone from the team.`;

    const body = turns
      .map((turn) => {
        const speaker =
          turn.role === "assistant"
            ? lang === "ar"
              ? "المساعد"
              : "Assistant"
            : lang === "ar"
            ? "أنا"
            : "Me";
        return `${speaker}: ${String(turn.content || "").replace(/\s+/g, " ").trim()}`;
      })
      .filter((line) => line.length > 4)
      .join("\n");

    let transcript = `${header}\n\n${body}`.trim();
    if (transcript.length > TRANSCRIPT_LIMIT) {
      transcript = `${transcript.slice(0, TRANSCRIPT_LIMIT - 1)}…`;
    }

    let filed = false;
    if (req.user) {
      const conversation = await getOrCreateGeneralConversation(req.user._id);
      const note = await Message.create({
        conversation: conversation._id,
        sender: req.user._id,
        content: transcript,
      });
      conversation.lastMessage = note._id;
      conversation.lastMessageAt = note.createdAt;
      await conversation.save();
      filed = true;
    }

    return res.json({
      success: true,
      whatsappUrl: `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(transcript)}`,
      filed,
    });
  } catch (error) {
    console.error("support assistant handoff failed:", error);
    return res.status(500).json({ success: false, message: "handoff failed" });
  }
};

export default { ask, handoff };

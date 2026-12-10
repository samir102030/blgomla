import Product from "../models/product.model.js";
import { productUnitPrice } from "./collectionPricing.js";
import supportBrain, { websiteModelProvider } from "./supportBrain.js";
import { SITE_URL } from "./supportTools.js";

const privateText = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[+٠-٩0-9][\s().-]*){8,}/iu;
const orderQuestion = /\b(?:my order|order status|track (?:my|an) order)\b|طلبي|طلبى|طلباتي|رقم الطلب|متابع[هة] الطلب|تتبع الطلب/iu;
const clean = value => typeof value === "string" ? value.trim() : "";

async function publicProductDetails({ sku }) {
  const skuValue = clean(sku);
  if (!skuValue || skuValue.length > 100) return { found: false };
  const product = await Product.findOne({
    sku: skuValue,
    isActive: true,
    deleted: { $ne: true },
    approvalStatus: "approved",
    audience: { $ne: "electronics" },
  }).select("name nameAr slug sku attributes price saleActive salePercentage stock").lean();
  if (!product) return { found: false };
  const { name, nameAr, slug, attributes, stock } = product;
  const price = productUnitPrice(product);
  return {
    found: true, name, nameAr, sku: product.sku,
    url: `${SITE_URL}/product/${encodeURIComponent(slug || String(product._id))}`,
    attributes: attributes?.slice(0, 25),
    price: Number.isFinite(price) && price > 0 ? price : null,
    currency: "EGP",
    inStock: Number.isFinite(stock) ? stock > 0 : null,
  };
}

const detailsTool = {
  spec: {
    name: "public_product_details",
    description: "Verified public catalog record, specifications, current price and stock by exact SKU. Compare products with separate calls. Missing attributes cannot confirm compatibility.",
    input_schema: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
  },
  run: publicProductDetails,
};

export function makeWebsiteConsultant({
  available = () => process.env.SUPPORT_WEB_ENABLED === "1" && Boolean(websiteModelProvider()),
  answer = supportBrain.answer,
} = {}) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!available()) return res.status(503).json({ message: "Website consultant unavailable" });
    const { message: raw, history = [], lang } = req.body || {};
    const message = clean(raw);
    const arabic = lang === "ar";
    if (!message || message.length > 800 || !Array.isArray(history) || history.length > 8 ||
        history.some(turn => !["user", "assistant"].includes(turn?.role) ||
          !clean(turn?.content) || clean(turn?.content).length > 2000)) {
      return res.status(400).json({ message: "Invalid conversation" });
    }
    if (orderQuestion.test(message)) {
      return res.json({
        reply: arabic ? "تقدر تتابع طلباتك بعد تسجيل الدخول من صفحة حسابك." : "Sign in to your account to track your orders.",
        suggestions: [{ label: arabic ? "حسابي" : "My account", action: "navigate", to: "/account" }],
        source: "account_link",
      });
    }
    if (privateText.test(message)) {
      return res.status(400).json({ message: "Remove personal contact or account details" });
    }
    if (/موظف|خدمة العملاء|\b(?:human|speak to someone)\b/iu.test(message)) {
      return res.json({
        reply: arabic ? "تقدر تكلم فريق الدعم من صفحة التواصل." : "You can reach our support team from the contact page.",
        suggestions: [{ label: arabic ? "تواصل مع الفريق" : "Contact support", action: "navigate", to: "/contact" }],
        source: "contact_link",
      });
    }
    const safeHistory = history.filter(turn => !privateText.test(turn.content) && !orderQuestion.test(turn.content))
      .map(({ role, content }) => ({ role, content: clean(content) }));
    try {
      const result = await answer({
        text: message, history: safeHistory, lang: arabic ? "ar" : "en", channel: "website",
        modelTimeoutMs: 9000, extraTools: [detailsTool], allowedTools: ["search_products", "shipping_facts"],
        modelOnly: true,
        systemExtra: "No account or order data is available in website chat. For product comparisons and compatibility use confirmed attributes from tools. Ask for missing model or specification. For unresolved support, returns or complaints, refer to /contact. Never infer private details, discounts or store policy.",
      });
      if (["model", "openai"].includes(result?.source) && result.text) {
        return res.json({ reply: result.text.slice(0, 2000), source: result.source });
      }
    } catch {
      return res.status(503).json({ message: "Website consultant unavailable" });
    }
    return res.status(503).json({ message: "Website consultant unavailable" });
  };
}

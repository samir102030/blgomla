import { productDocumentTarget, serveProductDocument } from "../scripts/product-document.mjs";

async function readProductShell() {
  try {
    const { default: html } = await import("../scripts/generated/product-shell.mjs");
    return html;
  } catch (error) {
    const code = error?.code === "ERR_MODULE_NOT_FOUND" ? error.code : "LOAD_FAILED";
    console.error("product_document_shell_unavailable", { code });
    throw error;
  }
}

export default function productDocument(req, res) {
  return serveProductDocument(
    req, res, req.query.reference, productDocumentTarget(process.env), readProductShell,
  );
}

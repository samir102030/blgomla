import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadProductShell, productDocumentTarget, serveProductDocument } from "../scripts/product-document.mjs";

export default function productDocument(req, res) {
  return serveProductDocument(req, res, req.query.reference, productDocumentTarget(process.env),
    () => loadProductShell(() => readFile(join(process.cwd(), "dist", "index.html"), "utf8"), process.env));
}

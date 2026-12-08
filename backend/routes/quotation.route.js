import express from "express";
import { optionalAuth } from "../middleware/optionalAuth.middleware.js";
import { protectRoute, requirePermission } from "../middleware/auth.middleware.js";
import {
  createQuotation,
  listQuotations,
  getQuotation,
  updateQuotationStatus,
  deleteQuotation,
  getQuotationStats,
  generateQuotationPDF,
} from "../controllers/quotation.controller.js";

const router = express.Router();

// Guests can request a quotation. Attach a valid signed-in account when present.
router.post("/", optionalAuth, createQuotation);

// Admin routes
router.get("/", protectRoute, requirePermission("quotations.view"), listQuotations);
router.get("/stats", protectRoute, requirePermission("quotations.view"), getQuotationStats);
router.get("/:quotationId", protectRoute, requirePermission("quotations.view"), getQuotation);
router.get("/:quotationId/pdf", protectRoute, requirePermission("quotations.view"), generateQuotationPDF);
router.put("/:quotationId", protectRoute, requirePermission("quotations.manage"), updateQuotationStatus);
router.delete("/:quotationId", protectRoute, requirePermission("quotations.manage"), deleteQuotation);

export default router;

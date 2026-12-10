import { useTranslation } from "react-i18next";
import type { StudentStatus } from "../../../stores/student.store";

export const inputCls =
  "w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-[var(--brand-primary)] focus:border-transparent";

export const STATUS_TONE: Record<StudentStatus, string> = {
  verified: "bg-[#009688]/10 text-[#009688]",
  pending: "bg-[#FFD600]/20 text-[#8a6d00]",
  rejected: "bg-red-100 text-red-700",
  suspended: "bg-red-100 text-red-700",
  expired: "bg-[#9E9E9E]/10 text-[#9E9E9E]",
};

export const btnPrimary =
  "bg-[#FFD600] text-[#333333] px-4 py-2 rounded-lg hover:bg-[#e6c100] transition-colors flex items-center justify-center gap-2 font-medium disabled:opacity-50";
export const btnGhost =
  "px-4 py-2 rounded-lg border border-gray-300 text-[#333333] hover:bg-gray-50 transition-colors flex items-center justify-center gap-2 font-medium disabled:opacity-50";

/** Whichever name the reader can actually read. */
export const useLocalName = () => {
  const { i18n } = useTranslation();
  const isAr = i18n.language === "ar";
  return (item?: { name?: string; nameAr?: string } | null) =>
    (isAr && item?.nameAr ? item.nameAr : item?.name) || "—";
};

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

export function DashboardPageUnavailable({ dashboard }: { dashboard: string }) {
  const { i18n } = useTranslation();
  const arabic = i18n.language.startsWith("ar");
  return (
    <section className="mx-auto max-w-2xl p-8">
      <h1 className="text-xl font-semibold">{arabic ? "هذه الصفحة غير متاحة" : "This page is unavailable"}</h1>
      <Link to={dashboard} className="mt-3 inline-block underline">
        {arabic ? "العودة إلى لوحة التحكم" : "Back to the dashboard"}
      </Link>
    </section>
  );
}

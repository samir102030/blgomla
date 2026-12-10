import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { axiosInstance } from "../lib/axios";

type Status = {
  ok: boolean;
  commit: string;
  environment: string;
  deployedAt: string | null;
  uptime: number;
  database: string;
  search: { engine: string; state: string; fallback?: boolean };
  assistant: { provider: string | null; state: string };
};

export default function SystemStatusPage() {
  const { i18n } = useTranslation();
  const ar = i18n.language.startsWith("ar");
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get<Status>("/v1/system-status", { signal: controller.signal, validateStatus: code => code === 200 || code === 503 })
      .then(({ data }) => {
        if (!data?.database || !data.search || !data.assistant) throw new Error("Unexpected system status");
        setStatus(data);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [refresh]);
  const text = (en: string, arabic: string) => ar ? arabic : en;
  const state = (value: string) => ({
    available: text("Available", "متاح"), unavailable: text("Unavailable", "غير متاح"),
    disabled: text("Disabled", "معطّل"), configured: text("Configured", "مُعدّ"),
    unconfigured: text("Not configured", "غير مُعدّ"),
  }[value] ?? value);
  const rows = [
    [text("Frontend version", "نسخة الواجهة"), import.meta.env.VITE_RELEASE_VERSION || "—"],
    [text("Frontend commit", "معرّف الواجهة"), import.meta.env.VITE_GIT_SHA || "—"],
    [text("Backend commit", "معرّف الخادم"), status?.commit ?? "—"],
    [text("Environment", "البيئة"), status?.environment ?? "—"],
    [text("Database", "قاعدة البيانات"), status ? state(status.database) : "—"],
    [text("Search", "البحث"), status ? `${status.search.engine} · ${state(status.search.state)}${status.search.fallback ? text(" (fallback)", " (بديل)") : ""}` : "—"],
    [text("AI assistant", "مساعد الذكاء الاصطناعي"), status ? [status.assistant.provider, state(status.assistant.state)].filter(Boolean).join(" · ") : "—"],
    [text("API uptime (seconds)", "مدة تشغيل الخادم (ثانية)"), status?.uptime ?? "—"],
    [text("Last deployment", "آخر نشر"), status?.deployedAt ? new Date(status.deployedAt).toLocaleString(i18n.language) : "—"],
  ];
  return <main className="mx-auto my-10 max-w-3xl px-5">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold">{text("System status", "حالة النظام")}</h1>
      <button type="button" className="rounded-md border px-3 py-2" onClick={() => {
        setStatus(undefined); setError(false); setRefresh(value => value + 1);
      }}>{text("Refresh", "تحديث")}</button>
    </div>
    {error ? <p role="alert" className="mb-3">{text("The API could not be reached.", "تعذّر الاتصال بالخادم.")}</p> :
      !status && <p role="status" className="mb-3">{text("Checking availability…", "جارٍ التحقق من الحالة…")}</p>}
    <dl className="overflow-hidden rounded-lg border">
      {rows.map(([label, value]) => <div className="grid grid-cols-[1fr_1.5fr] gap-3 border-b p-3 last:border-0" key={label}>
        <dt>{label}</dt><dd className="break-all font-medium" dir="auto">{value}</dd>
      </div>)}
    </dl>
  </main>;
}

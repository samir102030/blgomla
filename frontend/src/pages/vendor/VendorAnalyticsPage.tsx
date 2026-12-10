import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { axiosInstance } from "../../lib/axios";

type ProductRow = { _id: string; name: string; nameAr?: string; sku?: string; stock?: number };
type Overview = { lowStock: ProductRow[]; status: Array<{ _id: string; orders: number; paidOrderValue: number }>;
  topProducts: Array<{ _id: string; product: ProductRow; units: number }> };

export default function VendorAnalyticsPage() {
  const { i18n } = useTranslation();
  const arabic = i18n.language.startsWith("ar");
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get<Overview>("/release-insights/vendor-overview", { params: { days }, signal: controller.signal })
      .then(({ data }) => { setReport(data); setFailed(false); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [days]);
  const name = (row: ProductRow) => (arabic && row.nameAr) || row.name;
  const panel = "rounded-lg border bg-white p-4";
  return <div className="mx-auto max-w-5xl space-y-5 text-gray-900">
    <h1 className="text-2xl font-semibold">{arabic ? "تحليلات متجرك" : "Store analytics"}</h1>
    <label>{arabic ? "الفترة بالأيام" : "Period in days"} <select className="rounded border px-3" value={days} onChange={event => setDays(Number(event.target.value))}>{[7,30,90].map(value => <option key={value}>{value}</option>)}</select></label>
    {failed ? <p role="alert">{arabic ? "تعذر تحميل التقرير" : "Unable to load the report"}</p> : !report ? <p role="status">{arabic ? "جاري التحميل" : "Loading"}</p> :
      <div className="grid gap-4 md:grid-cols-2">
        <section className={panel}><h2 className="mb-2 font-semibold">{arabic ? "الطلبات وقيمة المدفوع حسب الحالة" : "Orders and paid order value by status"}</h2><ul>{report.status.map(row => <li key={row._id}>{row._id} · {row.orders} · {row.paidOrderValue.toLocaleString()} EGP</li>)}</ul>{!report.status.length && <p>—</p>}</section>
        <section className={panel}><h2 className="mb-2 font-semibold">{arabic ? "أكثر المنتجات تسليمًا" : "Most delivered products"}</h2><ul>{report.topProducts.map(row => <li key={row._id}>{name(row.product)} · {row.units}</li>)}</ul>{!report.topProducts.length && <p>—</p>}</section>
        <section className={panel}><h2 className="mb-2 font-semibold">{arabic ? "مخزون منخفض" : "Low stock"}</h2><ul>{report.lowStock.map(row => <li key={row._id}>{name(row)} · {row.sku} · {row.stock}</li>)}</ul>{!report.lowStock.length && <p>—</p>}</section>
      </div>}
  </div>;
}

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { axiosInstance } from "../../lib/axios";
import { useCan } from "../../lib/permissions";

const endpoint = "/catalogue-enrichment";
const fields = ["nameAr", "metaTitle", "metaDescription"] as const;
type Field = typeof fields[number];
type Draft = { productId: string; field: Field; value: string; source: string };
type Product = { _id: string; name: string; sku?: string } & Partial<Record<Field, string>>;
type Batch = { _id: string; status: string; revision?: number; history?: Array<{ action: string; at: string; source?: string; fromRevision?: number }>;
  items: Array<Omit<Draft, "value"> & { name: string; sku: string; before: string | null; after: string }> };
const queues = [
  ["metadata", "Missing catalogue metadata", "بيانات الكتالوج الناقصة"],
  ["nameAr", "Missing Arabic name", "أسماء عربية ناقصة"],
  ["seo", "Missing SEO metadata", "بيانات SEO ناقصة"],
  ["compatibility", "No explicit compatibility field", "بدون حقل توافق صريح"],
  ["attributes", "Missing attributes", "سمات ناقصة"],
  ["brand", "Missing brand", "علامة تجارية ناقصة"],
  ["description", "Missing description", "وصف ناقص"],
  ["images", "Missing images", "صور ناقصة"],
  ["price", "Missing or non-positive price", "أسعار ناقصة أو غير موجبة"],
] as const;
const panel = "rounded-lg border border-gray-200 bg-white p-4";
const button = "rounded-md border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-100 disabled:opacity-50";

function safeCsv(value: unknown) {
  const text = String(value ?? "");
  return '"' + (/^[=+\-@\t\r]/.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
}

export default function CatalogueEnrichmentPage() {
  const { i18n } = useTranslation();
  const label = (en: string, ar: string) => i18n.language.startsWith("ar") ? ar : en;
  const approve = useCan()("products.approve");
  const [data, setData] = useState<Product[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [queue, setQueue] = useState<string>("metadata");
  const [batchesAfter, setBatchesAfter] = useState<string | null>(null);
  const [editing, setEditing] = useState<Batch | null>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [items, setItems] = useState<Draft[]>([]);
  const [productId, setProduct] = useState("");
  const [field, setField] = useState<Field>("nameAr");
  const [value, setValue] = useState("");
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const errorMessage = (error: unknown) => {
    if (error && typeof error === "object" && "response" in error) {
      const response = error.response as { data?: { message?: string } } | undefined;
      if (response?.data?.message) return response.data.message;
    }
    return "The catalogue review service is unavailable.";
  };
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get<{ data: Product[]; next: string | null }>(endpoint + "/candidates", { signal: controller.signal, params: { issue: queue } })
      .then(({ data }) => { setData(data.data); setAfter(data.next); })
      .catch(error => { if (!controller.signal.aborted) setFeedback(errorMessage(error)); });
    return () => controller.abort();
  }, [queue]);
  useEffect(() => {
    const controller = new AbortController();
    axiosInstance.get<{ data: Batch[]; next: string | null }>(endpoint + "/batches", { signal: controller.signal })
      .then(({ data }) => { setBatches(data.data); setBatchesAfter(data.next); }).catch(error => { if (!controller.signal.aborted) setFeedback(errorMessage(error)); });
    return () => controller.abort();
  }, []);
  const submit = async (work: () => Promise<void>) => {
    setBusy(true);
    setFeedback("");
    try { await work(); } catch (error) { setFeedback(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const ensureDraft = () => {
    const item = { productId, field, value: value.trim(), source: source.trim() };
    if (!item.productId || !item.value || !item.source) return;
    setItems(current => [...current.filter(old => old.productId !== productId || old.field !== field), item]);
    setValue("");
    setSource("");
  };
  const exportBatch = (batch: Batch) => {
    const rows = [["productId","sku","field","before","after","source","status"], ...batch.items.map(item =>
      [item.productId, item.sku, item.field, item.before, item.after, item.source, batch.status])];
    const file = URL.createObjectURL(new Blob(["\uFEFF", rows.map(row => row.map(safeCsv).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = file;
    link.download = `catalogue-${batch._id}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(file), 1000);
  };

  return <div className="mx-auto max-w-6xl space-y-5 p-4 text-gray-900">
    <h1 className="text-2xl font-semibold">{label("Catalogue data review", "مراجعة بيانات الكتالوج")}</h1>
    {editing && <button className={button} onClick={() => { setItems([]); setEditing(null); }}>{label("Cancel edit", "إلغاء التعديل")}</button>}
    {feedback && <p role="status" className="rounded-md bg-amber-50 p-3">{feedback}</p>}
    <section className={panel}>
      <h2 className="mb-3 font-semibold">{editing ? label("Edit saved draft", "تعديل مسودة محفوظة") : label("New proposal", "اقتراح جديد")}</h2>
      <div className="mb-4 flex flex-wrap gap-4">
        <label>{label("Review queue", "قائمة المراجعة")}<select value={queue} className="ms-2 rounded border p-2"
          onChange={event => { setQueue(event.target.value); setProduct(""); setData([]); setAfter(null); }}>
          {queues.map(([key, en, ar]) => <option key={key} value={key}>{label(en, ar)}</option>)}
        </select></label>
        <label>{label("Import CSV draft", "استيراد مسودات CSV")}
          <input className="ms-2 block" type="file" accept=".csv,text/csv" disabled={busy} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            if (file.size > 512 * 1024) { setFeedback(label("CSV must be up to 512 KiB", "الحد الأقصى لملف CSV هو 512 كيلوبايت")); return; }
            void submit(async () => {
              const { data } = await axiosInstance.post<{ data: Batch[]; proposals: number }>(endpoint + "/batches/import", { csv: await file.text() });
              setBatches(old => [...data.data, ...old]);
              setFeedback(label(`${data.proposals} proposals imported as drafts`, `تم استيراد ${data.proposals} اقتراح كمسودات`));
            });
          }} />
          <small className="text-gray-600"><code>productId,field,value,source</code></small>
        </label>
      </div>
      <form className="grid gap-3 md:grid-cols-2" onSubmit={event => { event.preventDefault(); ensureDraft(); }}>
        <label>{label("Product missing metadata", "منتج ببيانات ناقصة")}<select required value={productId} onChange={event => setProduct(event.target.value)} className="mt-1 block w-full rounded border p-2">
          <option value="">—</option>{data.map(product => <option key={product._id} value={product._id}>{product.name} · {product.sku}</option>)}
          {[...new Map((editing?.items ?? []).filter(item => !data.some(row => row._id === item.productId))
            .map(item => [item.productId, item])).values()].map(item => <option key={item.productId} value={item.productId}>{item.name} · {item.sku}</option>)}
        </select></label>
        <label>{label("Field", "الحقل")}<select value={field} onChange={event => setField(event.target.value as Field)} className="mt-1 block w-full rounded border p-2">
          {fields.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label>{label("Proposed value", "القيمة المقترحة")}<input required value={value} maxLength={field === "metaDescription" ? 300 : field === "metaTitle" ? 180 : 240} onChange={event => setValue(event.target.value)} className="mt-1 block w-full rounded border p-2" /></label>
        <label>{label("Evidence source", "مصدر الدليل")}<input required value={source} maxLength={500} onChange={event => setSource(event.target.value)} className="mt-1 block w-full rounded border p-2" /></label>
        <p>{label("Current value", "القيمة الحالية")} · {data.find(row => row._id === productId)?.[field] || "—"}</p>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy || (items.length >= 30 && !items.some(item => item.productId === productId && item.field === field))}>{label("Add or replace proposal", "إضافة أو استبدال الاقتراح")}</button>
          {after && <button type="button" className={button} disabled={busy} onClick={() => void submit(async () => {
            const response = await axiosInstance.get<{ data: Product[]; next: string | null }>(endpoint + "/candidates", { params: { after, issue: queue } });
            setData(old => [...old, ...response.data.data]); setAfter(response.data.next);
          })}>{label("Load more products", "عرض منتجات أخرى")}</button>}
        </div>
      </form>
      {items.length > 0 && <div className="mt-4 border-t pt-3">
        <ul className="mb-3 list-inside list-disc">{items.map((item, index) => <li key={`${item.productId}:${item.field}`}>{item.field} · {item.value} <button className={button} onClick={() => setItems(old => old.filter((_, position) => position !== index))}>{label("Remove", "إزالة")}</button></li>)}</ul>
        <button className={button} disabled={busy} onClick={() => void submit(async () => {
          const { data } = editing
            ? await axiosInstance.put<{ data: Batch }>(`${endpoint}/batches/${editing._id}`, { items, revision: editing.revision ?? 1 })
            : await axiosInstance.post<{ data: Batch }>(endpoint + "/batches", { items });
          setBatches(old => editing ? old.map(batch => batch._id === editing._id ? data.data : batch) : [data.data, ...old]);
          setItems([]); setEditing(null);
        })}>{editing ? label("Save draft revision", "حفظ نسخة المسودة") : label("Save review batch", "حفظ دفعة للمراجعة")}</button>
      </div>}
    </section>
    <section className={panel}>
      <h2 className="mb-3 font-semibold">{label("Review batches", "دفعات المراجعة")}</h2>
      {batches.length === 0 ? <p>{label("No saved batches.", "لا توجد دفعات محفوظة.")}</p> : batches.map(batch => <article className="mb-3 rounded border p-3" key={batch._id}>
        <p className="font-medium">{batch.status} · {batch.items.length} · {label("Revision", "النسخة")} {batch.revision ?? 1}</p>
        {!!batch.history?.length && <details className="text-sm text-gray-700"><summary>{label("Revision history", "سجل التعديلات")}</summary>
          <ul>{batch.history.map((entry, index) => <li key={index}>{new Date(entry.at).toLocaleString()} · {entry.action} {entry.fromRevision ?? entry.source ?? ""}</li>)}</ul>
        </details>}
        <dl className="my-2 space-y-2">{batch.items.map(item => <div key={`${item.productId}:${item.field}`}>
          <dt>{item.name} · {item.sku} · {item.field}</dt><dd className="text-sm text-gray-700">{item.before || "—"} → {item.after} · {item.source}</dd>
        </div>)}</dl>
        <div className="flex flex-wrap gap-2">
          <button className={button} onClick={() => exportBatch(batch)}>CSV</button>
          {batch.status === "draft" && <button className={button} disabled={busy || items.length > 0} onClick={() => {
            setEditing(batch);
            setItems(batch.items.map(item => ({ productId: item.productId, field: item.field, value: item.after, source: item.source })));
          }}>{label("Edit draft", "تعديل المسودة")}</button>}
          {approve && (batch.status === "draft" || batch.status === "applied") &&
            (batch.status === "draft" ? ["preview", "apply", "reject"] : ["rollback"]).map(action =>
              <button key={action} disabled={busy} className={button} onClick={() => void submit(async () => {
                const { data } = await axiosInstance.post<{ status?: string; data?: Array<{ conflict: boolean }> }>(`${endpoint}/batches/${batch._id}/${action}`, { revision: batch.revision ?? 1 });
                if (data.status) setBatches(old => old.map(row => row._id === batch._id ? {...row, status: data.status!} : row));
                if (data.data) setFeedback(label(`Preview: ${data.data.filter(item => item.conflict).length} conflicts`, `المعاينة: ${data.data.filter(item => item.conflict).length} تعارض`));
              })}>{({preview:label("Dry run","معاينة"),apply:label("Apply","اعتماد وتطبيق"),reject:label("Reject","رفض"),rollback:label("Rollback","تراجع")})[action]}</button>)
          }
        </div>
      </article>)}
      {batchesAfter && <button className={button} disabled={busy} onClick={() => void submit(async () => {
        const { data } = await axiosInstance.get<{ data: Batch[]; next: string | null }>(endpoint + "/batches", { params: { after: batchesAfter } });
        setBatches(old => [...old, ...data.data]); setBatchesAfter(data.next);
      })}>{label("Load earlier batches", "عرض الدفعات الأقدم")}</button>}
    </section>
  </div>;
}

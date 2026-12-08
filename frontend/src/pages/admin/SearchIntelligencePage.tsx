import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { axiosInstance } from "../../lib/axios";

type Group = "category" | "brand" | "vendor" | "type";
type QualityRow = {
  _id: string | null; label?: string; products: number; withArabicName: number;
  withDescription: number; withModel: number; withBrand: number; withSpecifications: number;
  withImages: number; withVerifiedEvidence: number; withCompatibleModelEvidence: number;
};
type Insight = {
  searches: number; uniqueSearchQueries: number; sessionsWithDistinctQueries: number; attributedOrders: number | null;
  searchFunnel: { searches: number; clicked: number; converted: number; zeroResults: number; averageLatencyMs: number | null; abandoned: number } | null;
  topSearches: { query: string; count: number }[];
  noResultSearches: { query: string; count: number }[];
  missingEvidenceSearches: { query: string; count: number }[];
  searchClicks: { productId: string; count: number; name?: string }[];
};
const coverageFields = ["products", "withArabicName", "withDescription", "withModel", "withBrand", "withSpecifications", "withImages", "withVerifiedEvidence", "withCompatibleModelEvidence"] as const;
const csvCell = (value: string | number) => {
  const text = String(value);
  return '"' + (/^[=+\-@\t\r]/.test(text) ? "'" + text : text).replace(/"/g, '""') + '"';
};
function percentage(value?: number, total?: number) {
  return total && value !== undefined ? `${(100 * value / total).toFixed(1)}%` : "—";
}

export default function SearchIntelligencePage() {
  const { t } = useTranslation();
  const label = (key: string) => t(`searchAdmin.${key}`);
  const [days, setDays] = useState(30);
  const [group, setGroup] = useState<Group>("category");
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<QualityRow[]>();
  const [insight, setInsight] = useState<Insight>();
  const [environment, setEnvironment] = useState<string>();
  const [analyticsError, setAnalyticsError] = useState(false);
  const [qualityError, setQualityError] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    setInsight(undefined);
    setAnalyticsError(false);
    axiosInstance.get("/analytics/insights", { params: { days }, signal: request.signal })
      .then(({ data }) => { setInsight(data.insights); setEnvironment(data.environment); })
      .catch(() => { if (!request.signal.aborted) setAnalyticsError(true); });
    return () => request.abort();
  }, [days]);
  useEffect(() => {
    const request = new AbortController();
    setRows(undefined);
    setQualityError(false);
    axiosInstance.get("/analytics/catalogue-quality", { params: { group }, signal: request.signal })
      .then(({ data }) => { setRows(data.rows); setEnvironment(data.environment); })
      .catch(() => { if (!request.signal.aborted) setQualityError(true); });
    return () => request.abort();
  }, [group]);
  const matching = useMemo(() => rows?.filter(row => (row.label ?? "").toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())) ?? [], [rows, filter]);
  const funnel = insight?.searchFunnel;
  const cards = [
    ["searches", insight?.searches], ["unique", insight?.uniqueSearchQueries],
    ["zero", percentage(funnel?.zeroResults, funnel?.searches)],
    ["latency", funnel?.averageLatencyMs == null ? "—" : Math.round(funnel.averageLatencyMs)],
    ["click", percentage(funnel?.clicked, funnel?.searches)], ["cart", percentage(funnel?.converted, funnel?.searches)],
    ["orders", insight?.attributedOrders ?? "—"], ["abandoned", funnel?.abandoned],
    ["refined", insight?.sessionsWithDistinctQueries],
  ] as const;
  const download = () => {
    const header = [label(group), ...coverageFields.map(label)];
    const data = matching.map(row => [row.label ?? label("unknown"), ...coverageFields.map(field => row[field])]);
    const url = URL.createObjectURL(new Blob(["\ufeff", [header, ...data].map(lines => lines.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `catalogue-${group}-coverage.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const list = (heading: string, data: { text: string; count: number }[]) => (
    <div className="rounded-lg border border-gray-200 p-4">
      <h3 className="mb-2 font-semibold">{label(heading)}</h3>
      {data.length ? <ul className="divide-y text-sm">{data.map((row, i) => (
        <li key={i} className="flex justify-between gap-4 py-1.5"><span dir="auto">{row.text}</span><b>{row.count}</b></li>
      ))}</ul> : <p className="text-sm text-gray-600">{label("none")}</p>}
    </div>
  );
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{label("title")}</h1>
        {environment && <p className="text-sm text-gray-600">{label(environment)}</p>}
      </header>
      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{label("activity")}</h2>
          <label className="text-sm">{label("period")}{" "}
            <select className="rounded border p-1" value={days} onChange={event => setDays(Number(event.target.value))}>
              <option value={7}>7</option><option value={30}>30</option><option value={90}>90</option>
            </select>
          </label>
        </div>
        {analyticsError ? <p role="alert">{label("error")}</p> : !insight ? <p role="status">{label("loading")}</p> : <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
            {cards.map(([name, value]) => <div key={name} className="rounded-lg bg-gray-50 p-3">
              <p className="text-sm text-gray-700">{label(name)}</p><strong className="text-xl">{value ?? "—"}</strong>
            </div>)}
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            {list("popular", insight.topSearches.map(row => ({ text: row.query, count: row.count })))}
            {list("demand", insight.noResultSearches.map(row => ({ text: row.query, count: row.count })))}
            {list("missingEvidence", insight.missingEvidenceSearches.map(row => ({ text: row.query, count: row.count })))}
            {list("productsClicked", insight.searchClicks.map(row => ({ text: row.name || row.productId, count: row.count })))}
          </div>
        </>}
      </section>
      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{label("coverage")}</h2>
          <Link to="/dashboard/products" className="text-sm underline">{label("aliases")}</Link>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label>{label("group")}{" "}
            <select value={group} onChange={event => setGroup(event.target.value as Group)} className="rounded border p-2">
              {(["category", "brand", "vendor", "type"] as const).map(value => <option value={value} key={value}>{label(value)}</option>)}
            </select>
          </label>
          <input aria-label={label("filter")} placeholder={label("filter")} value={filter}
            onChange={event => setFilter(event.target.value)} className="rounded border p-2" />
          <button type="button" disabled={!matching.length} onClick={download} className="rounded border p-2 disabled:opacity-50">{label("export")}</button>
        </div>
        {qualityError ? <p role="alert">{label("error")}</p> : !rows ? <p role="status">{label("loading")}</p> :
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full text-start text-sm">
              <thead className="sticky top-0 bg-gray-50"><tr><th scope="col" className="p-2 text-start">{label(group)}</th>
                {coverageFields.map(field => <th scope="col" key={field} className="p-2 text-start">{label(field)}</th>)}
              </tr></thead>
              <tbody className="divide-y">{matching.map(row => (
                <tr key={row._id ?? ""}><th scope="row" className="p-2 text-start font-normal">{row.label ?? label("unknown")}</th>
                  {coverageFields.map(field => <td key={field} className="p-2 tabular-nums">{row[field]}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        }
      </section>
    </div>
  );
}

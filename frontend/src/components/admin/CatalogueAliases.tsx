import { useState } from "react";
import { useTranslation } from "react-i18next";
import { axiosInstance } from "../../lib/axios";

type Target = { _id: string; name: string; nameAr?: string };
type Alias = {
  _id: string; phrase: string; target: string; active: boolean; kind: "category" | "brand";
  history: { action: string; at: string; by: string }[];
};

export default function CatalogueAliases({ categories, brands }: { categories: Target[]; brands: Target[] }) {
  const { t, i18n } = useTranslation();
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [phrase, setPhrase] = useState("");
  const [kind, setKind] = useState<"category" | "brand">("category");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = (key: string) => t(`catalogueAlias.${key}`);
  const refresh = async () => {
    const { data } = await axiosInstance.get<{ data: Alias[] }>("/products/search-aliases");
    setAliases(data.data);
  };
  const save = async (alias: { phrase: string; kind: string; target: string; active: boolean }) => {
    setBusy(true);
    setError("");
    try {
      await axiosInstance.put("/products/search-aliases", alias);
      await refresh();
    } catch {
      setError(label("error"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="rounded-xl border border-gray-200 bg-white p-4"
      onToggle={event => { if (event.currentTarget.open) void refresh().catch(() => setError(label("error"))); }}>
      <summary className="cursor-pointer font-semibold">{label("title")}</summary>
      {error && <p role="status" className="mt-2 text-sm text-red-700">{error}</p>}
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault();
        void save({ phrase, kind, target, active: true });
      }}>
        <label className="grid gap-1 text-sm">
          {label("phrase")}
          <input value={phrase} onChange={event => setPhrase(event.target.value)} maxLength={80} minLength={2}
            required className="rounded border p-2" />
        </label>
        <label className="grid gap-1 text-sm">
          {label("type")}
          <select value={kind} onChange={event => { setKind(event.target.value as "category" | "brand"); setTarget(""); }}
            className="rounded border p-2">
            <option value="category">{label("category")}</option><option value="brand">{label("brand")}</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          {label("target")}
          <select value={target} onChange={event => setTarget(event.target.value)} required className="max-w-72 rounded border p-2">
            <option value="">{label("choose")}</option>
            {(kind === "category" ? categories : brands).map(item =>
              <option key={item._id} value={item._id}>{i18n.language === "ar" ? item.nameAr || item.name : item.name}</option>)}
          </select>
        </label>
        <button disabled={busy} className="rounded bg-[var(--brand-primary)] px-4 py-2 text-sm text-white">{label("save")}</button>
      </form>
      <ul className="mt-3 divide-y text-sm">
        {aliases.map(alias => (
          <li className="py-2" key={alias._id}>
            <button type="button" className="font-semibold underline" onClick={() => {
              setPhrase(alias.phrase); setKind(alias.kind); setTarget(alias.target);
            }}>{alias.phrase}</button>
            {alias.active && <button type="button" disabled={busy} className="mx-3 text-red-700 underline"
              onClick={() => void save({ ...alias, active: false })}>{label("disable")}</button>}
            <details className="mt-1">
              <summary className="cursor-pointer">{label("history")}</summary>
              {alias.history.map((entry, index) => (
                <p key={index} className="text-gray-600">
                  {label(entry.action)} · {new Date(entry.at).toLocaleString(i18n.language)} · <bdi>{entry.by}</bdi>
                </p>
              ))}
            </details>
          </li>
        ))}
      </ul>
    </details>
  );
}

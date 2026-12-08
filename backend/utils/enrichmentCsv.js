import { parseString } from "@fast-csv/parse";

const columns = ["productId", "field", "value", "source"];
export const maxEnrichmentRows = 1_000;

export function parseEnrichmentCsv(csv) {
  if (typeof csv !== "string" || !csv.trim() || Buffer.byteLength(csv) > 512 * 1024) {
    throw Object.assign(new Error("Choose a non-empty UTF-8 CSV up to 512 KiB"), { status: 400 });
  }
  return new Promise((resolve, reject) => {
    const rows = [];
    const invalid = message => Object.assign(new Error(message), { status: 400 });
    const parser = parseString(csv, { headers: values => {
      if (values.length !== columns.length || !columns.every(column => values.includes(column))) {
        throw invalid("CSV headers must be productId, field, value, source");
      }
      return values;
    }, trim: true, ignoreEmpty: true, strictColumnHandling: true });
    parser.on("data-invalid", (_row, n) => parser.destroy(invalid(`CSV row ${n + 1} has the wrong number of columns`)));
    parser.on("data", row => {
      rows.push(row);
      if (rows.length > maxEnrichmentRows) parser.destroy(invalid("Use up to 1,000 proposals per import"));
    });
    parser.once("error", error => reject(error.status ? error : invalid("Invalid CSV quoting or headers")));
    parser.once("end", () => rows.length ? resolve(rows) : reject(invalid("CSV has no proposals")));
  });
}

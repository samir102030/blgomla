import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import ExcelJS from "exceljs";
import geoip from "geoip-lite";
import XLSX from "../utils/xlsxCompat.js";
import { generateCategoryTemplate, parseCategoryExcel } from "../utils/categoryExcel.js";
import {
  generateStudentCategoryTemplate, parseStudentCategoryExcel,
  generateStudentProductTemplate, parseStudentProductExcel, exportStudentProductsToExcel,
} from "../utils/studentCatalogExcel.js";

test("Excel templates preserve Arabic, hierarchy, and numeric fields", async () => {
  const categories = await parseCategoryExcel(await generateCategoryTemplate());
  assert.equal(categories[0].nameAr, "أنظمة المراقبة");
  assert.equal(categories[1].parentName, categories[0].name);

  const { rows: departments } = await parseStudentCategoryExcel(await generateStudentCategoryTemplate());
  assert.equal(departments[1].parentName, departments[0].name);
  const { rows: [product] } = await parseStudentProductExcel(await generateStudentProductTemplate());
  const exported = await exportStudentProductsToExcel([{ ...product, description: "Board", images: [] }], () => "Starter kits");
  const { rows: [roundTrip] } = await parseStudentProductExcel(exported);
  assert.equal(roundTrip.nameAr, product.nameAr);
  assert.equal(roundTrip.sku, product.sku);
  assert.equal(roundTrip.price, product.price);
  assert.equal(roundTrip.stock, product.stock);
  await assert.rejects(XLSX.read(Buffer.from("invalid workbook")));
});

test("ExcelJS streaming archive opens with the updated ZIP dependencies", async () => {
  const stream = new PassThrough();
  const output = [];
  stream.on("data", chunk => output.push(chunk));
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream });
  const worksheet = writer.addWorksheet("Inventory");
  worksheet.addRow(["SKU", "Stock"]).commit();
  worksheet.addRow(["TEST-001", 12]).commit();
  await writer.commit();

  const input = new PassThrough();
  input.end(Buffer.concat(output));
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input);
  const rows = [];
  for await (const sheet of reader) {
    for await (const row of sheet) rows.push(row.values.slice(1));
  }
  assert.deepEqual(rows, [["SKU", "Stock"], ["TEST-001", 12]]);
});

test("bundled GeoIP supports Cairo, IPv6 and unknown addresses", () => {
  const egypt = geoip.lookup("197.32.128.1");
  assert.equal(egypt.country, "EG");
  assert.equal(egypt.region, "C");
  assert.equal(egypt.city, "Cairo");
  assert.equal(geoip.lookup("2001:4860:4860::8888").country, "US");
  assert.equal(geoip.lookup("127.0.0.1"), null);
});

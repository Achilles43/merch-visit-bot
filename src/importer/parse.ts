import ExcelJS from "exceljs";
import { classifyRow, type SkipReason, type ValidRouteRow } from "../domain/routeRows.ts";
import { cleanText } from "../domain/shopKey.ts";

export interface ParsedRow extends ValidRouteRow {
  sheet: string;
  region: string;
}

export interface ParseStats {
  sheets: number;
  sheetsWithoutHeader: string[];
  rowsRead: number; // non-blank data rows
  rowsValid: number;
  skipped: Partial<Record<SkipReason, number>>;
}

export interface ParsedWorkbook { rows: ParsedRow[]; stats: ParseStats }

/** Header prefixes → field. Matching by prefix tolerates "პარტნიორი.ქსელი (Клиенты)" variants. */
const HEADERS: Array<[prefix: string, field: "routeCode" | "chain" | "shopName" | "address" | "amount" | "day"]> = [
  ["მენეჯერი", "routeCode"],
  ["პარტნიორი", "chain"],
  ["შეთანხმება", "shopName"],
  ["მისამართი", "address"],
  ["თანხა", "amount"],
  ["დღე", "day"],
];

/** ExcelJS cell value → primitive (handles rich text, formulas, hyperlinks, dates). */
function primitive(v: ExcelJS.CellValue): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("result" in v) return primitive(v.result as ExcelJS.CellValue);
    if ("text" in v) return String(v.text);
    if ("error" in v) return null;
  }
  return String(v);
}

/** "503 - აჭარა - ბათუმი" → "აჭარა - ბათუმი", "121 ვარკეთილი 1" → "ვარკეთილი 1". */
export function regionFromSheet(name: string): string {
  return cleanText(name).replace(/^\d+[\s\-–.]*/, "").trim() || cleanText(name);
}

export async function parseRoutesWorkbook(input: string | Buffer): Promise<ParsedWorkbook> {
  const wb = new ExcelJS.Workbook();
  if (typeof input === "string") await wb.xlsx.readFile(input);
  else await wb.xlsx.load(input as unknown as ArrayBuffer);

  const rows: ParsedRow[] = [];
  const stats: ParseStats = { sheets: 0, sheetsWithoutHeader: [], rowsRead: 0, rowsValid: 0, skipped: {} };

  for (const ws of wb.worksheets) {
    stats.sheets++;
    // Locate the header row (first 15 rows) and map columns by header text.
    let headerRow = 0;
    const cols: Partial<Record<(typeof HEADERS)[number][1], number>> = {};
    for (let r = 1; r <= Math.min(15, ws.rowCount) && !headerRow; r++) {
      const row = ws.getRow(r);
      row.eachCell((cell, c) => {
        const text = cleanText(primitive(cell.value)).toLowerCase();
        for (const [prefix, field] of HEADERS) if (text.startsWith(prefix) && cols[field] === undefined) cols[field] = c;
      });
      if (cols.routeCode !== undefined && cols.shopName !== undefined && cols.day !== undefined) headerRow = r;
      else for (const k of Object.keys(cols)) delete cols[k as keyof typeof cols];
    }
    if (!headerRow) {
      stats.sheetsWithoutHeader.push(ws.name);
      continue;
    }

    const region = regionFromSheet(ws.name);
    const get = (row: ExcelJS.Row, c: number | undefined) => (c === undefined ? null : primitive(row.getCell(c).value));
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const result = classifyRow({
        routeCode: get(row, cols.routeCode),
        chain: get(row, cols.chain),
        shopName: get(row, cols.shopName),
        address: get(row, cols.address),
        amount: get(row, cols.amount), // only inspected to recognise junk rows; never stored
        day: get(row, cols.day),
      });
      if (!result.ok) {
        if (result.reason === "blank_row") continue;
        stats.rowsRead++;
        stats.skipped[result.reason] = (stats.skipped[result.reason] ?? 0) + 1;
        continue;
      }
      stats.rowsRead++;
      stats.rowsValid++;
      rows.push({ ...result.row, sheet: ws.name, region });
    }
  }
  return { rows, stats };
}

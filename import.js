// Turns a spreadsheet into MiTally history entries
import { parseMessage, payee } from "./parser.js";
const CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
const clean = v => String(v ?? "").replace(/,/g, " ").replace(/\s+/g, " ").trim();

function hash(text, seed) {
  let h = seed;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  let out = "";
  for (let i = 0; i < 6; i++) { out += CHARS[h % 64]; h = Math.floor(h / 64); }
  return out;
}
// The same row always gets the same ID, so a second upload adds nothing twice
function rowId(time, key) {
  let id = "";
  for (let i = 0, t = time; i < 8; i++) { id = CHARS[t % 64] + id; t = Math.floor(t / 64); }
  return id + hash(key, 2166136261) + hash(key, 40389);
}
// Excel stores dates as day numbers in the sheet's own local time
function toDate(n) {
  const d = new Date(Math.round((n - 25569) * 86400) * 1000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}
export const slot = (date, type, amount) => [date.toDateString(), type, amount].join("|");

export async function readSheet(file) {
  const XLSX = await import("https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs");
  // raw keeps CSV dates as text, so day and month are never swapped
  const book = XLSX.read(await file.arrayBuffer(), { raw: true });
  return normalise(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 }));
}

// Excel day number from a number or "dd/mm/yyyy" text
function serial(value) {
  if (typeof value === "number") return value;
  const m = String(value ?? "").trim().match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  return m ? Date.UTC(m[3], m[2] - 1, m[1], 12) / 864e5 + 25569 : undefined;
}

// Accepts the original export (Period, INR...) and MiTally's own (Date, Amount...), with or without a title row
export function normalise(table) {
  const top = table.findIndex(r => r.includes("Period") || (r.includes("Date") && r.includes("Amount")));
  if (top < 0) throw new Error("columns");
  const head = table[top];
  // "row" is the line number in the spreadsheet; empty lines are ignored
  const rows = table.slice(top + 1).map((r, n) => {
    const row = { row: top + n + 2, blank: !r.some(v => String(v ?? "").trim()) };
    head.forEach((h, i) => { if (!(h in row)) row[h] = r[i]; });
    return row;
  }).filter(r => !r.blank);
  if (head.includes("Period")) return rows.map(r => ({ ...r, Period: serial(r.Period) }));
  return rows.map(r => {
    const type = clean(r.Type).toLowerCase(), message = String(r.Message ?? "");
    const invest = type === "invest" || clean(r.Category) === "Investments";
    return {
      row: r.row,
      Period: serial(r.Date),
      "Income/Expense": type === "income" ? "Income" : type === "expense" || type === "invest" ? "Exp." : clean(r.Type),
      INR: Number(String(r.Amount ?? "").replace(/,/g, "")),
      Category: invest && type !== "income" ? "Investments" : r.Category,
      Subcategory: r["Sub category"],
      Accounts: r["Paid using"] || r.Bank,
      // A full bank message is reduced to who was paid
      Note: parseMessage(message) ? payee(message) || "" : message
    };
  });
}

// existing: how many entries are already there for each day, type and amount
export function build(rows, existing = new Map()) {
  const left = new Map(existing), seen = new Map(), items = {}, cats = new Map();
  const count = { expense: 0, invest: 0, income: 0, skipped: 0, already: 0 }, skipped = [];
  const skip = (r, reason, key = "skipped") => {
    count[key]++;
    const date = typeof r.Period === "number" ? toDate(r.Period).toLocaleDateString("en-GB") : "";
    skipped.push({ Row: r.row, Reason: reason, Date: date, Type: clean(r["Income/Expense"]), Amount: r.INR ?? "", Category: clean(r.Category), "Paid using": clean(r.Accounts), Note: clean(r.Note) });
  };
  for (const r of rows) {
    const kind = clean(r["Income/Expense"]), amount = Number(r.INR), category = clean(r.Category);
    let type = kind === "Exp." ? "expense" : kind === "Income" ? "income" : "";
    const problem = /^transfer/i.test(kind) ? "Transfer between your own accounts"
      : /balance/i.test(kind) ? "Opening balance"
      : !type ? "Type must be expense, income or invest"
      : typeof r.Period !== "number" ? "Date missing or not dd/mm/yyyy"
      : !(amount > 0) ? "Amount missing, zero or negative" : "";
    if (problem) { skip(r, problem); continue; }
    if (type === "expense" && category === "Investments") type = "invest";
    const date = toDate(r.Period), sub = clean(r.Subcategory), account = clean(r.Accounts);
    const name = clean(r.Note || r.Subcategory || r.Category).slice(0, 80);
    const key = [r.Period, account, amount, name, type].join("|");
    seen.set(key, (seen.get(key) || 0) + 1);
    const at = slot(date, type, amount);
    if (left.get(at) > 0) { left.set(at, left.get(at) - 1); skip(r, "Already there: same date, amount and type", "already"); continue; }
    const item = { type, amount, name, v: account };
    if (type === "expense") {
      item.c = category || "Others";
      item.s = sub;
      if (!cats.has(item.c)) cats.set(item.c, new Set());
      if (sub) cats.get(item.c).add(sub);
    }
    items[rowId(date.getTime(), key + "|" + seen.get(key))] = item;
    count[type]++;
  }
  return { items, cats, count, skipped };
}

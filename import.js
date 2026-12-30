// Turns the Excel export into MiTally history entries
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
  const book = XLSX.read(await file.arrayBuffer());
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
}

// existing: how many entries are already there for each day, type and amount
export function build(rows, existing = new Map()) {
  const left = new Map(existing), seen = new Map(), items = {}, cats = new Map();
  const count = { expense: 0, invest: 0, income: 0, skipped: 0, already: 0 };
  for (const r of rows) {
    const kind = clean(r["Income/Expense"]), amount = Number(r.INR), category = clean(r.Category);
    let type = kind === "Exp." ? "expense" : kind === "Income" ? "income" : "";
    if (!type || !(amount > 0) || typeof r.Period !== "number") { count.skipped++; continue; }
    if (type === "expense" && category === "Investments") type = "invest";
    const date = toDate(r.Period), sub = clean(r.Subcategory), account = clean(r.Accounts);
    const name = clean(r.Note || r.Subcategory || r.Category).slice(0, 80);
    const key = [r.Period, account, amount, name, type].join("|");
    seen.set(key, (seen.get(key) || 0) + 1);
    const at = slot(date, type, amount);
    if (left.get(at) > 0) { left.set(at, left.get(at) - 1); count.already++; continue; }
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
  return { items, cats, count };
}

// Reads Indian bank/UPI/card messages
const IGNORE = /\b(otp|declined|failed|unsuccessful|will be|requested|due on|is due)\b|(payment|amount).{0,60}(received|credited).{0,40}credit card/i;
const AMOUNT = /(?:\brs\.?|\binr\b|₹)\s*([\d,]+(?:\.\d{1,2})?)/i;
const ACTION = /\b(debited|spent|paid|withdrawn|sent|purchase|deducted|credited|received|deposited|refunded)\b/i;
const INCOME = /^(credited|received|deposited|refunded)$/i;
const INVEST = /\b(sip|mutual fund|zerodha|groww|upstox|kuvera|ppf|nps|recurring deposit|fixed deposit|indian clearing)\b/i;
const REF = /\b(?:ref(?:erence)?|utr|rrn|upi)\b[\s.:#/-]*(?:no\.?|id)?[\s.:#/-]*(\d{9,})/i;

export function parseMessage(text = "") {
  if (IGNORE.test(text)) return null;
  const amount = text.match(AMOUNT);
  const action = text.match(ACTION);
  if (!amount || !action) return null;
  let type = INCOME.test(action[1]) ? "income" : "expense";
  if (type === "expense" && INVEST.test(text)) type = "invest";
  return { type, amount: Number(amount[1].replace(/,/g, "")), ref: text.match(REF)?.[1] };
}

// Firebase push IDs start with the time the entry was saved
const CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
export const pushTime = id => [...id.slice(0, 8)].reduce((t, c) => t * 64 + CHARS.indexOf(c), 0);

export function monthTotals(entries, now = new Date()) {
  const totals = { income: 0, expense: 0, invest: 0 };
  const seen = new Map();
  for (const [id, { text }] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const p = parseMessage(text);
    const time = pushTime(id);
    const date = new Date(time);
    if (!p || date.getMonth() !== now.getMonth() || date.getFullYear() !== now.getFullYear()) continue;
    const key = p.ref ? p.ref + p.type + p.amount : text;
    // Same reference, or identical text within 2 minutes, counts once
    const duplicate = seen.has(key) && (p.ref || time - seen.get(key) < 120000);
    seen.set(key, time);
    if (!duplicate) totals[p.type] += p.amount;
  }
  return totals;
}

// Reads Indian bank/UPI/card messages
const IGNORE = /\b(otp|declined|failed|unsuccessful|will be|requested|due on|is due)\b|(payment|amount).{0,60}(received|credited).{0,40}credit card/i;
// Rs 500, INR:500, 500 INR, or "credited by 500" with no currency
const AMOUNTS = [/(?:\brs\b\.?|\binr\b\.?|₹)\s*[:\-]?\s*(\d[\d,]*(?:\.\d{1,2})?)/i, /\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:inr\b|rs\b|rupees\b|₹)/i, /\b(?:credited|debited)\s+(?:by|with|for)\s+(\d[\d,]*(?:\.\d{1,2})?)\b/i,
  // "10000 credited", but not "A/c 1234 credited"
  /(?<!(?:a\/c|acct|account|ac|ending|no\.?)\s*)\b(\d[\d,]*(?:\.\d{1,2})?)\s+(?:(?:is|has been|was)\s+)?(?:credited|debited)\b/i];
const ACTION = /\b(debited|spent|paid|withdrawn|sent|purchase|deducted|credited|received|deposited|refunded|refund|cashback|credit(?!\s*(?:card|limit|score))|cr(?=\b))\b/i;
const INCOME = /^(credited|received|deposited|refunded|refund|cashback|credit|cr)$/i;
const INVEST = /\b(sip|mutual fund|zerodha|groww|upstox|kuvera|ppf|nps|recurring deposit|fixed deposit|indian clearing)\b/i;
const REF = /\b(?:ref(?:erence)?|utr|rrn|upi)\b[\s.:#/-]*(?:no\.?|id)?[\s.:#/-]*(\d{9,})/i;

const typedCache = new Map(), parsed = new Map(), months = new WeakMap();
export function manual(text) {
  if (!text?.startsWith("manual:")) return null;
  if (!typedCache.has(text)) typedCache.set(text, JSON.parse(text.slice(7)));
  return typedCache.get(text);
}

export function parseMessage(text = "") {
  if (!parsed.has(text)) parsed.set(text, read(text));
  return parsed.get(text);
}

function read(text) {
  const own = manual(text);
  if (own) return { type: own.type, amount: own.amount, manual: true };
  if (IGNORE.test(text)) return null;
  const amount = AMOUNTS.map(r => text.match(r)).find(Boolean);
  const action = text.match(ACTION);
  if (!amount || !action) return null;
  let type = INCOME.test(action[1]) ? "income" : "expense";
  if (type === "expense" && INVEST.test(text)) type = "invest";
  return { type, amount: Number(amount[1].replace(/,/g, "")), ref: text.match(REF)?.[1] };
}

// Firebase push IDs start with the time the entry was saved
const CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
export const pushTime = id => [...id.slice(0, 8)].reduce((t, c) => t * 64 + CHARS.indexOf(c), 0);

export const CATEGORIES = ["Food", "Groceries", "Travel", "Shopping", "Bills", "Health", "Rent/EMI", "Others"];
const RULES = [
  ["Food", /swiggy|zomato|restaurant|cafe|hotel|bakery|domino/i],
  ["Groceries", /grocer|bigbasket|blinkit|zepto|dmart|supermarket|kirana/i],
  ["Travel", /uber|\bola\b|rapido|irctc|redbus|petrol|fuel|fastag|metro|indigo/i],
  ["Shopping", /amazon|flipkart|myntra|ajio|meesho/i],
  ["Bills", /electricity|recharge|airtel|\bjio\b|broadband|water bill|\bgas\b|netflix/i],
  ["Health", /pharm|medical|hospital|apollo|clinic/i],
  ["Rent/EMI", /\brent\b|\bemi\b|loan/i]
];

// Payee name, so one correction applies to later payments to the same place
export function merchant(text) {
  const m = text.match(/(?:\bat|\bto|\btowards|\bInfo:?|\bon \d{1,2}-\w{3}-\d{2,4} on|;)\s+(?!(?:a\/c|ac|acct|your)\b)([A-Za-z][A-Za-z0-9&' _-]{2,30}?)(?=\s+(?:on|ref|upi|via|credited|from)\b|[.,;]|$)/i);
  return m ? m[1].trim().toLowerCase() : "";
}

export const categorise = text => RULES.find(r => r[1].test(text))?.[0] || "Others";

// Maps each repeat to the first copy: same reference number, or identical text within 2 minutes.
// Typed-in entries are never merged.
export function repeats(entries) {
  const found = new Map(), seen = new Map(), recent = [];
  for (const [id, { text, from }] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const p = parseMessage(text);
    if (!p || p.manual) continue;
    const key = p.ref ? p.ref + p.type + p.amount : text, time = pushTime(id), first = seen.get(key);
    if (first && (p.ref || time - first.time < 120000)) {
      found.set(id, first.id);
      first.time = time;
      continue;
    }
    // One SMS and one email about the same amount, close together, are one payment
    const email = String(from || "").includes("@");
    const twin = recent.find(r => !r.paired && r.email !== email && r.type === p.type && r.amount === p.amount && time - r.time < 600000 && !(r.ref && p.ref && r.ref !== p.ref));
    if (twin) {
      twin.paired = true;
      found.set(id, twin.id);
      continue;
    }
    seen.set(key, { id, time });
    recent.push({ id, time, email, ...p });
  }
  return found;
}

// Each list of entries is sorted into months once
export function monthList(entries, now = new Date()) {
  if (!months.has(entries)) months.set(entries, byMonth(entries));
  return months.get(entries).get(now.getFullYear() * 12 + now.getMonth()) || [];
}

function byMonth(entries) {
  const skip = repeats(entries), map = new Map();
  for (const [id, { text }] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const p = parseMessage(text);
    const date = new Date(pushTime(id));
    if (!p || skip.has(id)) continue;
    const key = date.getFullYear() * 12 + date.getMonth();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id, text, date, ...p });
  }
  return map;
}

export function monthTotals(entries, now) {
  const totals = { income: 0, expense: 0, invest: 0 };
  for (const t of monthList(entries, now)) totals[t.type] += t.amount;
  return totals;
}

export const BANKS = [["HDFC", /hdfc/i], ["ICICI", /icic/i], ["Axis", /axis[\s.]?bank|axisbk/i], ["SBI", /\bsbi\b|sbiinb|sbiupi|sbipsg|state bank/i], ["Kotak", /kotak/i], ["Yes Bank", /yes\s?bank/i], ["IDFC First", /idfc/i], ["IndusInd", /indusind/i], ["PNB", /\bpnb\b|punjab national/i], ["Bank of Baroda", /bank of baroda|\bbob\b/i], ["Canara", /canara/i], ["Union Bank", /union bank/i]];
export const APPS = [["PhonePe", /phone\s?pe/i], ["GPay", /g\s?pay|google\s?pay/i], ["Paytm", /paytm/i], ["Amazon Pay", /amazon\s?pay/i], ["CRED", /\bcred\b/i], ["BHIM", /\bbhim\b/i]];
// The name that appears first in the message is usually the sender's own
const first = (list, text) => list.map(([n, r]) => [n, text.search(r)]).filter(x => x[1] >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];
export const bankOf = text => first(BANKS, text) || "Other bank";
export const appOf = text => first(APPS, text) || "";

export function skipReason(text = "") {
  if (IGNORE.test(text)) return "Looks like an OTP, failed, future or card-bill payment message";
  if (!AMOUNTS.some(r => r.test(text))) return "No amount found";
  return "No word such as credited or debited";
}

const VPA = /(?:\bto|\bat|\btowards|\bvpa|;)[\s:]*(?:vpa\s+)?([a-z0-9][\w.-]*@[a-z]{2,})/i;
const UPI_PATH = /\bUPI\/(?:P2[AM]\/)?\d{6,}\/([A-Za-z][\w .&']{1,30}?)(?=[\/.,;\r\n-]|$)/i;
// First name after a lead word such as "to" or "from"
const nameAfter = (text, lead) => text.match(new RegExp("(?:" + lead + ")\\s+(?!(?:a\\/c|ac|acct|account|your|card|rs|inr|vpa|block|report|dispute)\\b)([A-Za-z][\\w&' -]{2,30}?)(?=\\s+(?:on|ref|upi|via|credited|debited|from|to)\\b|[.,;]|$)", "i"))?.[1].trim();

// Who was paid: a UPI ID or a name, as written in the message
export const payee = text => manual(text) ? manual(text).name : text.match(VPA)?.[1] || text.match(UPI_PATH)?.[1].trim() || nameAfter(text, "\\bat|\\bto|\\btowards|\\bInfo:?|;") || merchant(text).replace(/^(?:block|report|dispute)\b.*/, "");

// From/To for display, using only what the message says
export function parties(text, type, bank) {
  const typed = manual(text);
  if (typed) return type === "income" ? { from: typed.name || "Not given", to: "You" } : { from: "You", to: typed.name || "Not given" };
  const digits = text.match(/(?:a\/c|acct?|account|card)\s*(?:no\.?\s*)?[x*]*(\d{3,6})\b/i)?.[1];
  const own = (bank === "Other bank" ? "Your account" : bank) + (digits ? " ••" + digits : "");
  return type === "income"
    ? { from: nameAfter(text, "\\bfrom|\\bby") || "Not in message", to: own }
    : { from: own, to: payee(text) || "Not in message" };
}

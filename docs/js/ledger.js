export const TIME_ZONE = "Asia/Hong_Kong";
export const SCHEMA_VERSION = 1;
export const MAX_CENTS = 99_999_999_999;
export const NOTE_LIMIT = 1000;
const DAY_MS = 86_400_000;
const hkCalendar = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function hongKongDate(instant = new Date()) {
  const parts = Object.fromEntries(hkCalendar.formatToParts(instant).map(p => [p.type, p.value]));
  return [parts.year.padStart(4, "0"), parts.month, parts.day].join("-");
}

export function validDate(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key) || key.startsWith("0000")) return false;
  const date = new Date(key + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key;
}

export function validMonth(month) {
  return typeof month === "string" && validDate(month + "-01");
}

export function moveMonth(month, offset) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 7);
}

export function monthGrid(month) {
  const date = new Date(month + "-01T00:00:00Z");
  const leading = (date.getUTCDay() + 6) % 7;
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  const days = Array.from({length: date.getUTCDate()}, (_, i) => month + "-" + String(i + 1).padStart(2, "0"));
  return [...Array(leading).fill(null), ...days];
}

export function parseAmount(raw, allowZero = false) {
  let value = String(raw).trim().normalize("NFKC");
  if (value.startsWith(".")) value = "0" + value;
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(value);
  if (!match) throw new Error("请输入港币金额，最多保留两位小数。");
  const cents = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) throw new Error("单笔金额最高为 HK$999,999,999.99。");
  if (!allowZero && cents === 0) throw new Error("消费金额须大于 0。");
  return cents;
}

// 存储使用可精确表示的整数分。汇总使用 BigInt，跨年累加也保留每一分。
export function money(cents, {signed = false, fixed = false, grouped = false} = {}) {
  const value = BigInt(cents);
  const abs = value < 0n ? -value : value;
  let whole = String(abs / 100n);
  if (grouped) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const part = abs % 100n;
  const fraction = fixed || part !== 0n ? "." + String(part).padStart(2, "0") : "";
  const sign = value < 0n ? "−" : signed && value > 0n ? "+" : "";
  return sign + whole + fraction;
}

export function emptyLedger(startDate) {
  return {currency: "HKD", startDate, rules: [{from: startDate, dailyCents: 20000}], expenses: []};
}

function validCents(value, minimum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= MAX_CENTS;
}

function validInstant(iso) {
  return typeof iso === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(iso) &&
    Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso;
}

function checkExpense(item) {
  if (!item || typeof item.id !== "string" || !uuidPattern.test(item.id) || !validDate(item.date) ||
      !validCents(item.amountCents, 1) || typeof item.note !== "string" || item.note.length > NOTE_LIMIT ||
      !validInstant(item.createdAt)) throw new Error("消费记录的 ID、日期、金额或备注无效。");
  return {id: item.id.toLowerCase(), date: item.date, amountCents: item.amountCents, note: item.note, createdAt: item.createdAt};
}

export function validateLedger(data) {
  if (!data || data.currency !== "HKD" || !validDate(data.startDate) ||
      !Array.isArray(data.rules) || !data.rules.length || !Array.isArray(data.expenses)) {
    throw new Error("账本缺少有效的币种、起始日、预算规则或消费明细。");
  }
  let previous = "";
  const rules = data.rules.map(rule => {
    if (!rule || !validDate(rule.from) || !validCents(rule.dailyCents, 0) || rule.from <= previous) {
      throw new Error("预算规则包含无效金额、重复日期或错误的日期顺序。");
    }
    previous = rule.from;
    return {from: rule.from, dailyCents: rule.dailyCents};
  });
  if (rules[0].from !== data.startDate) throw new Error("首条预算规则与预算起始日不一致。");
  const ids = new Set();
  const expenses = data.expenses.map(entry => {
    const expense = checkExpense(entry);
    if (ids.has(expense.id)) throw new Error("备份含有重复的消费 ID。");
    ids.add(expense.id);
    return expense;
  });
  return {currency: "HKD", startDate: data.startDate, rules, expenses};
}

export function newExpense(date, amountCents, note) {
  return checkExpense({id: crypto.randomUUID(), date, amountCents, note, createdAt: new Date().toISOString()});
}

export function addExpense(ledger, entry) {
  const expense = checkExpense(entry);
  if (ledger.expenses.some(item => item.id === expense.id)) throw new Error("此笔消费已存在。");
  return {...ledger, expenses: [...ledger.expenses, expense]};
}

export function deleteExpense(ledger, id) {
  const expenses = ledger.expenses.filter(item => item.id !== id);
  if (expenses.length === ledger.expenses.length) throw new Error("这条消费已不存在，请核对当前明细。");
  return {...ledger, expenses};
}

export function changeBudget(ledger, from, dailyCents, today) {
  if (!validDate(from) || from < today || from < ledger.startDate) {
    throw new Error("请选择今天或之后、且已开始记账的生效日期。");
  }
  if (!validCents(dailyCents, 0)) throw new Error("每日预算金额无效。");
  const rules = ledger.rules.filter(rule => rule.from !== from);
  rules.push({from, dailyCents});
  rules.sort((a, b) => a.from.localeCompare(b.from));
  return {...ledger, rules};
}

export function budgetOn(ledger, day) {
  let budget = 0;
  for (const rule of ledger.rules) {
    if (rule.from > day) break;
    budget = rule.dailyCents;
  }
  return budget;
}

const ordinal = key => Date.parse(key + "T00:00:00Z") / DAY_MS;

export function balances(ledger, today) {
  const end = ordinal(today) + 1;
  let available = 0n;
  for (const [i, rule] of ledger.rules.entries()) {
    if (rule.from > today) break;
    const nextRule = ledger.rules[i + 1];
    const until = nextRule ? Math.min(end, ordinal(nextRule.from)) : end;
    available += BigInt(until - ordinal(rule.from)) * BigInt(rule.dailyCents);
  }
  const dailySpend = new Map();
  for (const item of ledger.expenses) {
    const cents = BigInt(item.amountCents);
    dailySpend.set(item.date, (dailySpend.get(item.date) || 0n) + cents);
    if (item.date >= ledger.startDate && item.date <= today) available -= cents;
  }
  return {available, dailySpend};
}

const stops = [[239, 36, 36], [239, 120, 21], [232, 194, 12], [128, 201, 26], [10, 193, 78]];
export function progress(available, dailyCents) {
  const ratio = dailyCents === 0 ? Number(available > 0) : Math.max(0, Math.min(1, Number(available) / dailyCents));
  const position = ratio * 4;
  const index = Math.min(3, Math.floor(position));
  const colors = stops[index].map((value, i) => Math.round(value + (stops[index + 1][i] - value) * (position - index)));
  const color = "#" + colors.map(value => value.toString(16).padStart(2, "0")).join("");
  return {ratio, color};
}

function csvField(value) {
  let text = String(value);
  const normalized = text.normalize("NFKC");
  if (/^[\s\u0000-\u001f\u007f\u200b-\u200f]*[=+@-]/u.test(normalized) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function toCSV(ledger, month = null) {
  if (month !== null && !validMonth(month)) throw new Error("导出月份无效。");
  const entries = ledger.expenses.filter(item => month === null || item.date.slice(0, 7) === month);
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  const rows = [["消费ID", "消费日期", "消费备注", "消费金额", "币种"]];
  for (const item of entries) rows.push([item.id, item.date, item.note, money(item.amountCents, {fixed: true}), ledger.currency]);
  return "\uFEFF" + rows.map(row => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

export function toBackup(ledger) {
  return JSON.stringify({format: "money-quest", version: SCHEMA_VERSION, operation: "export",
    backedUpAt: new Date().toISOString(), ledger}, null, 2);
}

export function fromBackup(text) {
  let file;
  try { file = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error("文件不是有效的 JSON。"); }
  if (!file || file.format !== "money-quest" || file.version !== SCHEMA_VERSION ||
      file.operation !== "export" || !validInstant(file.backedUpAt)) {
    throw new Error("备份标识、版本或备份时间无效。请选择 Money Quest 导出的完整 JSON。");
  }
  return validateLedger(file.ledger);
}

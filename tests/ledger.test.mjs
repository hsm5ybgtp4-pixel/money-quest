import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyLedger, parseAmount, money, newExpense, addExpense, deleteExpense, balances, budgetOn,
  changeBudget, hongKongDate, validDate, monthGrid, moveMonth, progress, toCSV, toBackup, fromBackup,
} from "../docs/js/ledger.js";

const start = "2028-01-31";
const next = "2028-02-01";
const initial = () => emptyLedger(start);
const item = (amount, date = start, note = "") => newExpense(date, parseAmount(amount), note);

test("整数分录入与格式化，86.33 只扣 86.33", () => {
  const book = addExpense(initial(), item("86.33"));
  assert.equal(balances(book, start).available, 11367n);
  for (const [value, cents] of [[".01", 1], ["0.10", 10], ["０．２０", 20], ["200.", 20000]]) {
    assert.equal(parseAmount(value), cents);
  }
  for (const invalid of ["", "0", "-1", "1e2", "1.111", "Infinity", "1000000000"]) {
    assert.throws(() => parseAmount(invalid));
  }
  assert.equal(money(11367n, {signed: true}), "+113.67");
  assert.equal(money(0n, {signed: true}), "0");
  assert.equal(money(-123456789n, {grouped: true}), "−1,234,567.89");
});

test("独立 ID、逐笔相加和删除", () => {
  const first = item("65");
  const second = item("80");
  const third = item("110");
  const book = [first, second, third].reduce(addExpense, initial());
  assert.equal(new Set(book.expenses.map(entry => entry.id)).size, 3);
  assert.equal(balances(book, start).available, -5500n);
  assert.equal(balances(deleteExpense(book, second.id), start).available, 2500n);
  assert.throws(() => addExpense(book, second));
  assert.throws(() => deleteExpense(book, "missing"));
});

test("零消费日、预算前记录和预记消费的累计边界", () => {
  let book = addExpense(initial(), item("17", "2028-01-30"));
  book = addExpense(book, item("86.33", next));
  assert.equal(balances(book, "2028-01-30").available, 0n);
  assert.equal(balances(book, start).available, 20000n);
  assert.equal(balances(book, next).available, 31367n);
  assert.equal(balances(book, "2028-02-02").available, 51367n);
});

test("预算分段累积，未来排期和替换同日规则均保留过去", () => {
  let book = changeBudget(initial(), next, 15000, start);
  book = changeBudget(book, next, 25000, next);
  assert.deepEqual(book.rules.map(rule => rule.dailyCents), [20000, 25000]);
  assert.equal(budgetOn(book, "2028-01-30"), 0);
  assert.equal(budgetOn(book, start), 20000);
  assert.equal(balances(book, next).available, 45000n);
  assert.equal(balances(book, "2028-02-02").available, 70000n);
  assert.throws(() => changeBudget(book, start, 30000, next));
});

test("多年规则和大额累计仍保留整数分", () => {
  const from = "0001-01-01";
  const through = "9999-12-31";
  const book = changeBudget(emptyLedger(from), from, 99_999_999_999, from);
  const days = (Date.parse(through) - Date.parse(from)) / 86400000 + 1;
  assert.equal(balances(book, through).available, BigInt(days) * 99_999_999_999n);
});

test("香港午夜独立于设备时区，正确处理闰日与周一列", () => {
  assert.equal(hongKongDate(new Date("2028-01-31T15:59:59.999Z")), start);
  assert.equal(hongKongDate(new Date("2028-01-31T16:00:00.000Z")), next);
  assert.equal(validDate("2028-02-29"), true);
  for (const bad of ["2027-02-29", "2028-02-30", "0000-01-01", "2028-2-01"]) assert.equal(validDate(bad), false);
  assert.deepEqual(monthGrid("2028-02").slice(0, 2), [null, next]);
  assert.equal(monthGrid("2028-02").at(-1), "2028-02-29");
  assert.equal(moveMonth("2028-01", -1), "2027-12");
  assert.equal(moveMonth("9999-12", 1), null);
  assert.equal(moveMonth("0001-01", -1), null);
});

test("进度条五个颜色节点、中间插值及负数", () => {
  const stops = [[-1n, 0, "#ef2424"], [0n, 0, "#ef2424"], [5000n, .25, "#ef7815"],
    [10000n, .5, "#e8c20c"], [15000n, .75, "#80c91a"], [20000n, 1, "#0ac14e"], [35000n, 1, "#0ac14e"]];
  for (const [amount, ratio, color] of stops) assert.deepEqual(progress(amount, 20000), {ratio, color});
  assert.equal(progress(7500n, 20000).color, "#ec9d11");
  assert.equal(progress(100n, 0).ratio, 1);
  assert.equal(progress(0n, 0).ratio, 0);
});

test("CSV 保留逐笔明细、筛选月份、保护公式并兼容中文 Excel", () => {
  let book = addExpense(initial(), item("86.33", start, '午饭,"菜"\n加汤'));
  book = addExpense(book, item("0.01", next, "  ＝1+2"));
  const all = toCSV(book);
  assert.equal(all.charCodeAt(0), 0xfeff);
  assert.ok(all.includes('"午饭,""菜""\n加汤","86.33","HKD"'));
  assert.ok(all.includes('"\'  ＝1+2","0.01","HKD"'));
  assert.ok(!toCSV(book, "2028-01").includes("＝1+2"));
  assert.ok(toCSV(initial()).endsWith('"币种"\r\n'));
});

test("完整 JSON 往返、重复 ID、规则和损坏字段校验", () => {
  const book = changeBudget(addExpense(initial(), item("9.99", next, "晚饭")), next, 12345, start);
  const file = toBackup(book);
  assert.deepEqual(fromBackup("\ufeff" + file), book);
  for (const damage of [
    f => { f.version = 9; }, f => { f.backedUpAt = "Invalid"; }, f => { f.ledger.currency = "USD"; },
    f => { f.ledger.expenses.push({...f.ledger.expenses[0], id: f.ledger.expenses[0].id.toUpperCase()}); },
    f => { f.ledger.rules.reverse(); }, f => { f.ledger.rules[0].from = next; }, f => { f.ledger.startDate = "2028-02-30"; },
    f => { f.ledger.expenses[0].amountCents = 1.1; }, f => { f.ledger.expenses[0].amountCents = -2; },
    f => { f.ledger.expenses[0].createdAt = "2028-02-30T00:00:00.000Z"; }, f => { delete f.ledger.expenses; },
  ]) {
    const corrupt = JSON.parse(file);
    damage(corrupt);
    assert.throws(() => fromBackup(JSON.stringify(corrupt)));
  }
  assert.throws(() => fromBackup("{"));
});

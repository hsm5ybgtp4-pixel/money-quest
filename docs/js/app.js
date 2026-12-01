import {
  TIME_ZONE, hongKongDate, validDate, validMonth, moveMonth, monthGrid, money, parseAmount,
  newExpense, addExpense, deleteExpense, changeBudget, budgetOn, balances, progress, toCSV, toBackup, fromBackup,
} from "./ledger.js";
import {storeName, operationNames, openDatabase, initialize, readLedger, writeLedger, listBackups} from "./storage.js";

const $ = id => document.getElementById(id);
const pageNames = {calendar: "消费日历", manage: "管理", day: "消费明细"};
const monthEnglish = new Intl.DateTimeFormat("en-US", {month: "long", year: "numeric", timeZone: "UTC"});
const weekdayChinese = new Intl.DateTimeFormat("zh-CN", {weekday: "long", timeZone: "UTC"});
const backupTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
let db, ledger, channel, selectedDay;
let today = hongKongDate();
let viewMonth = today.slice(0, 7);
let page = "calendar";
let summary;
let saving = false;
let budgetDirty = false;
let refreshSequence = 0;
let historySequence = 0;
let toastTimer, dateTimer;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function icon(name, className = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  svg.setAttribute("class", ("icon " + className).trim());
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "./icons/ui.svg#" + name);
  svg.append(use);
  return svg;
}

function dateLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return year + "年" + month + "月" + (day ? day + "日" : "");
}

function calendarHash(month) {
  return month === today.slice(0, 7) ? "#calendar" : "#calendar/" + month;
}

function notice(text) {
  clearTimeout(toastTimer);
  $("error-box").hidden = true;
  $("notice").textContent = text;
  $("notice").hidden = false;
  toastTimer = setTimeout(() => { $("notice").hidden = true; }, 2600);
}

function errorMessage(error) {
  if (error?.name === "QuotaExceededError") return "设备存储空间不足。请释放空间后重试。";
  if (["InvalidStateError", "SecurityError", "NotAllowedError"].includes(error?.name)) return "浏览器未提供可写的本地存储，请检查浏览器设置并重新打开。";
  return error?.message || "请检查本地存储并重试。";
}

function showError(text) {
  $("notice").hidden = true;
  $("error-text").textContent = text;
  $("error-box").hidden = false;
}

function paintCalendar() {
  const first = new Date(viewMonth + "-01T00:00:00Z");
  $("english-month").textContent = monthEnglish.format(first).toUpperCase();
  $("month-title").textContent = first.getUTCFullYear() + "年 " + (first.getUTCMonth() + 1) + "月";
  $("prev-month").disabled = !moveMonth(viewMonth, -1);
  $("next-month").disabled = !moveMonth(viewMonth, 1);
  const grid = document.createDocumentFragment();
  for (const date of monthGrid(viewMonth)) {
    if (!date) {
      const blank = element("span");
      blank.setAttribute("aria-hidden", "true");
      grid.append(blank);
      continue;
    }
    const future = date > today;
    const beforeStart = date < ledger.startDate;
    const spent = summary.dailySpend.get(date) || 0n;
    const difference = BigInt(budgetOn(ledger, date)) - spent;
    const state = future ? "future" : beforeStart ? "before-start" : difference < 0n ? "over-budget" : "in-budget";
    const displayValue = beforeStart || (future && spent === 0n) ? "—" : money(difference, {signed: true});
    const cell = element("a", "day-cell " + state);
    cell.href = "#day/" + date;
    cell.dataset.date = date;
    cell.append(element("span", "date-number", Number(date.slice(-2))), element("span", "cell-amount", displayValue));
    if (displayValue.length >= 7) cell.classList.add("long-amount");
    let description = "当日差额 " + displayValue + " 港币";
    if (future) description = spent > 0n ? "有预记消费，预计差额 " + displayValue + " 港币" : "未来日期";
    if (beforeStart) description = spent > 0n ? "预算起始日前，已记录消费 " + money(spent) + " 港币" : "预算尚未生效";
    if (date === today) {
      cell.classList.add("today");
      cell.setAttribute("aria-current", "date");
      const mark = element("span", "cell-marker today-mark");
      mark.setAttribute("aria-hidden", "true");
      cell.append(mark);
      description = "今天，" + description;
    } else if (spent > 0n && (future || beforeStart)) {
      cell.append(icon(future ? "clock" : "list", "cell-marker"));
    }
    cell.setAttribute("aria-label", dateLabel(date) + "，" + description);
    cell.title = dateLabel(date) + " · " + description;
    grid.append(cell);
  }
  $("day-grid").replaceChildren(grid);
  const {available} = summary;
  const {ratio, color} = progress(available, budgetOn(ledger, today));
  $("available-value").textContent = money(available, {grouped: true});
  $("available-money").classList.toggle("negative", available <= 0n);
  $("budget-track").classList.toggle("empty", available <= 0n);
  $("budget-track").setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
  $("budget-track").setAttribute("aria-valuetext", "累计可花 " + money(available) + " 港币");
  $("budget-fill").style.width = (ratio * 100) + "%";
  $("budget-fill").style.backgroundColor = color;
}

function paintDay() {
  const day = selectedDay;
  const future = day > today;
  const beforeStart = day < ledger.startDate;
  $("back-day").href = calendarHash(viewMonth);
  $("day-title").textContent = dateLabel(day);
  const weekday = weekdayChinese.format(new Date(day + "T00:00:00Z"));
  $("day-weekday").textContent = weekday + (day === today ? " · 今天" : "");
  $("day-context").hidden = !future && !beforeStart;
  $("day-context").textContent = beforeStart
    ? "预算从" + dateLabel(ledger.startDate) + "起算。此前的消费仅保留明细。"
    : "预记消费将在该日期到来时计入累计预算。";
  $("spent-label").textContent = future ? "已预记消费" : "当日总消费";
  $("remaining-label").textContent = future ? "预计当日剩余" : "当日剩余预算";
  $("records-title").textContent = future ? "预记消费明细" : "消费明细";
  const spent = summary.dailySpend.get(day) || 0n;
  const remaining = BigInt(budgetOn(ledger, day)) - spent;
  $("day-spent").textContent = money(spent, {grouped: true});
  $("day-remaining").textContent = beforeStart ? "—" : money(remaining, {grouped: true});
  $("remaining-money").querySelector(".unit").hidden = beforeStart;
  $("remaining-money").classList.toggle("inactive", beforeStart);
  $("remaining-money").classList.toggle("negative", !beforeStart && remaining < 0n);
  const records = ledger.expenses.filter(item => item.date === day);
  const list = document.createDocumentFragment();
  for (const item of records) {
    const row = element("li");
    const remove = element("button", "delete-record");
    remove.type = "button";
    remove.dataset.id = item.id;
    remove.setAttribute("aria-label", "删除" + (item.note || "消费") + "，" + money(item.amountCents) + " 港币");
    remove.title = "删除这笔消费";
    remove.append(icon("trash"));
    row.append(element("span", "record-note", item.note || "未填写备注"), element("span", "record-value", "HK$" + money(item.amountCents, {grouped: true})), remove);
    list.append(row);
  }
  $("expense-list").replaceChildren(list);
  $("empty-expenses").hidden = records.length !== 0;
  $("empty-expenses").textContent = future ? "尚无预记消费" : "当天还没有消费记录";
}

async function paintHistory() {
  const seq = ++historySequence;
  if (page !== "manage" || !$("history").open) return;
  try {
    const backups = await listBackups(db);
    if (seq !== historySequence) return;
    const list = document.createDocumentFragment();
    for (const backup of backups) {
      const row = element("li");
      const label = element("div");
      label.append(element("strong", "", "V" + backup.version + " · " + operationNames[backup.operation]),
        element("small", "", backupTime.format(new Date(backup.backedUpAt)) + " · " + backup.count + " 笔"));
      const restore = element("button", "restore", "恢复");
      restore.type = "button";
      restore.dataset.version = backup.version;
      restore.setAttribute("aria-label", "恢复版本 " + backup.version);
      row.append(label, restore);
      list.append(row);
    }
    $("backup-list").replaceChildren(list);
  } catch (error) { showError("读取历史备份失败。" + errorMessage(error)); }
}

function paintManage() {
  const daily = budgetOn(ledger, today);
  $("current-budget").textContent = "当前 HK$" + money(daily, {grouped: true});
  const earliest = today < ledger.startDate ? ledger.startDate : today;
  $("budget-from").min = earliest;
  if (!budgetDirty) {
    $("budget-from").value = earliest;
    $("budget-amount").value = money(budgetOn(ledger, earliest));
  }
  $("start-date").textContent = "预算起始日为" + dateLabel(ledger.startDate) + "。";
  const rules = document.createDocumentFragment();
  for (const rule of [...ledger.rules].reverse()) {
    const row = element("li");
    row.append(element("span", "", dateLabel(rule.from) + (rule.from > today ? " · 待生效" : "")),
      element("strong", "", "HK$" + money(rule.dailyCents, {grouped: true})));
    rules.append(row);
  }
  $("rule-list").replaceChildren(rules);
  $("csv-month").textContent = dateLabel(viewMonth) + " · CSV";
  void paintHistory();
}

function paint() {
  if (!ledger) return;
  summary = balances(ledger, today);
  if (page === "calendar") paintCalendar();
  else if (page === "day") paintDay();
  else paintManage();
}

function showRoute(focus = true) {
  if (!ledger) return;
  const [name, key] = location.hash.slice(1).split("/");
  if (name === "day" && validDate(key)) {
    page = "day";
    if (selectedDay !== key) $("expense-form").reset();
    selectedDay = key;
    viewMonth = key.slice(0, 7);
  } else {
    page = name === "manage" ? "manage" : "calendar";
    viewMonth = validMonth(key) ? key : today.slice(0, 7);
    selectedDay = undefined;
  }
  for (const id of Object.keys(pageNames)) $(id + "-page").hidden = id !== page;
  const tab = page === "manage" ? "manage" : "calendar";
  for (const id of ["calendar", "manage"]) {
    const link = $("nav-" + id);
    if (id === tab) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("nav-calendar").href = calendarHash(viewMonth);
  $("nav-manage").href = "#manage/" + viewMonth;
  document.title = "Money Quest · " + (page === "day" ? dateLabel(selectedDay) : pageNames[page]);
  paint();
  if (focus) {
    $(page === "calendar" ? "month-title" : page + "-title").focus({preventScroll: true});
    window.scrollTo(0, 0);
  }
}

function stepMonth(offset) {
  const month = moveMonth(viewMonth, offset);
  if (!month) return;
  history.replaceState(null, "", calendarHash(month));
  showRoute(false);
}

async function save(operation, update, version) {
  if (saving) return false;
  saving = true;
  $("error-box").hidden = true;
  $("add-expense").disabled = true;
  $("save-budget").disabled = true;
  try {
    const committed = await writeLedger(db, operation, update, version);
    ++refreshSequence;
    ledger = committed;
  } catch (error) {
    showError("保存失败，此次更改未写入。" + errorMessage(error));
    return false;
  } finally {
    saving = false;
    $("add-expense").disabled = false;
    $("save-budget").disabled = false;
  }
  if (operation === "budget" || operation === "restore" || operation === "import") budgetDirty = false;
  paint();
  channel?.postMessage("changed");
  return true;
}

async function refresh() {
  if (!ledger) return;
  const seq = ++refreshSequence;
  try {
    const current = await readLedger(db);
    if (seq !== refreshSequence) return;
    ledger = current;
    paint();
  } catch (error) { showError("读取本地账本失败。" + errorMessage(error)); }
}

function checkDate() {
  clearTimeout(dateTimer);
  const now = new Date();
  const actual = hongKongDate(now);
  if (today !== actual) {
    today = actual;
    showRoute(false);
  }
  const midnight = Date.parse(today + "T00:00:00+08:00") + 86400000;
  dateTimer = setTimeout(checkDate, Math.min(60000, Math.max(100, midnight - now.getTime() + 25)));
}

function resume() {
  checkDate();
  void refresh();
}

async function confirmChange(title, message, action) {
  const dialog = $("confirm-dialog");
  if (dialog.open) return false;
  $("confirm-title").textContent = title;
  $("confirm-body").textContent = message;
  $("confirm-action").textContent = action;
  dialog.returnValue = "cancel";
  const result = new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once: true}));
  dialog.showModal();
  return result;
}

function download(name, type, content) {
  try {
    const url = URL.createObjectURL(new Blob([content], {type}));
    const link = element("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) { showError("导出失败。" + errorMessage(error)); }
}

$("prev-month").addEventListener("click", () => stepMonth(-1));
$("next-month").addEventListener("click", () => stepMonth(1));
$("day-grid").addEventListener("click", event => {
  const link = event.target.closest("a[data-date]");
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  history.pushState({fromCalendar: viewMonth}, "", link.hash);
  showRoute();
});
$("back-day").addEventListener("click", event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (history.state?.fromCalendar === viewMonth) history.back();
  else { history.replaceState(null, "", calendarHash(viewMonth)); showRoute(); }
});
window.addEventListener("hashchange", () => showRoute());
$("close-error").addEventListener("click", () => { $("error-box").hidden = true; });
$("retry").addEventListener("click", () => location.reload());

$("expense-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const day = selectedDay;
    const entry = newExpense(day, parseAmount($("expense-amount").value), $("expense-note").value);
    if (await save("add", current => addExpense(current, entry))) {
      if (selectedDay === day) $("expense-form").reset();
      notice("已保存消费");
    }
  } catch (error) { showError(errorMessage(error)); }
});
$("expense-list").addEventListener("click", async event => {
  const button = event.target.closest("button[data-id]");
  if (button && await save("delete", current => deleteExpense(current, button.dataset.id))) notice("已删除消费");
});
$("budget-form").addEventListener("input", () => { budgetDirty = true; });
$("budget-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const from = $("budget-from").value;
    const cents = parseAmount($("budget-amount").value, true);
    if (await save("budget", current => changeBudget(current, from, cents, hongKongDate()))) notice("预算规则已保存");
  } catch (error) { showError(errorMessage(error)); }
});
$("history").addEventListener("toggle", paintHistory);
$("backup-list").addEventListener("click", async event => {
  const button = event.target.closest("button[data-version]");
  if (!button) return;
  const version = Number(button.dataset.version);
  const confirmed = await confirmChange("恢复版本 V" + version + "？", "消费明细与预算规则会替换为该版本。恢复前的账本会另存为历史备份。", "恢复");
  if (confirmed && await save("restore", null, version)) notice("已恢复版本 V" + version);
});
$("export-month").addEventListener("click", () => download("Money-Quest-" + viewMonth + ".csv", "text/csv;charset=utf-8", toCSV(ledger, viewMonth)));
$("export-all").addEventListener("click", () => download("Money-Quest-all-" + today + ".csv", "text/csv;charset=utf-8", toCSV(ledger)));
$("export-json").addEventListener("click", () => download("Money-Quest-backup-" + today + ".json", "application/json;charset=utf-8", toBackup(ledger)));
$("import-json").addEventListener("click", () => $("backup-file").click());
$("backup-file").addEventListener("change", async () => {
  const file = $("backup-file").files[0];
  $("backup-file").value = "";
  if (!file) return;
  try {
    const imported = fromBackup(await file.text());
    const description = "文件含 " + imported.expenses.length + " 笔消费，预算从" + dateLabel(imported.startDate) + "起算。导入会替换当前账本，同时保留导入前的备份。";
    if (await confirmChange("导入完整备份？", description, "导入") && await save("import", () => imported)) notice("已导入完整账本");
  } catch (error) { showError("导入失败，原账本已保留。" + errorMessage(error)); }
});

async function prepareOffline() {
  const status = $("offline-status");
  if (!("serviceWorker" in navigator)) {
    status.textContent = "离线缓存不可用，请通过 HTTPS 或 localhost 打开。";
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register("./sw.js", {scope: "./", updateViaCache: "none"});
    const worker = registration.installing;
    if (worker) worker.addEventListener("statechange", () => {
      if (worker.state === "redundant" && !registration.active) status.textContent = "离线缓存未完成，请联网重新打开。";
    });
    await navigator.serviceWorker.ready;
    status.textContent = "离线缓存已就绪";
  } catch {
    status.textContent = navigator.serviceWorker.controller ? "离线缓存已就绪" : "离线缓存未完成，请联网重新打开。";
  }
}

async function start() {
  void prepareOffline();
  try {
    db = await openDatabase();
    db.onversionchange = () => {
      db.close();
      showError("本地账本版本已变更，请刷新页面后继续。");
    };
    ledger = await initialize(db);
    $("loading").hidden = true;
    $("navigation").hidden = false;
    if ("BroadcastChannel" in window) {
      channel = new BroadcastChannel(storeName);
      channel.onmessage = () => { void refresh(); };
    }
    checkDate();
    showRoute(false);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) resume(); });
  } catch (error) {
    $("loading").hidden = true;
    $("fatal-message").textContent = errorMessage(error);
    $("fatal").hidden = false;
  }
}
void start();

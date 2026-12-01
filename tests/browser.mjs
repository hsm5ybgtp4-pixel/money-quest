import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
import {setTimeout as sleep} from "node:timers/promises";
import {serve} from "../scripts/serve.mjs";
import {fromBackup} from "../docs/js/ledger.js";

const {chromium} = createRequire(import.meta.url)("playwright");
const {server, url} = await serve(0);
const tempRoot = path.resolve(process.env.MQ_TEST_TMPDIR || tmpdir());
const profile = await mkdtemp(path.join(tempRoot, "money-quest-qa-"));
const jan = "2028-01-31", feb = "2028-02-01", second = "2028-02-02";
const janNote = '午饭,"菜"\n加汤';
const febNote = "\t=1+2";
const errors = [];
let context, page;

async function launch(offline = false) {
  context = await chromium.launchPersistentContext(profile, {
    channel: process.env.MQ_BROWSER_CHANNEL || "chrome", headless: true, offline,
    locale: "zh-CN", timezoneId: "America/Los_Angeles", viewport: {width: 390, height: 844},
    isMobile: true, hasTouch: true, acceptDownloads: true,
  });
  page = context.pages()[0];
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(offline ? "2028-02-01T16:00:01Z" : "2028-01-31T15:59:59.920Z"));
  await page.goto(url);
  await page.locator("#month-title").waitFor();
}

async function state() {
  return page.evaluate(async () => {
    const {storeName} = await import("./js/storage.js");
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(storeName);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(["state", "backups"]);
        const book = tx.objectStore("state").get("current");
        const history = tx.objectStore("backups").getAll();
        tx.oncomplete = () => { db.close(); resolve({book: book.result, backups: history.result}); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  });
}

async function until(fn, label) {
  const deadline = Date.now() + 7500;
  do {
    const result = await fn();
    if (result) return result;
    await sleep(35);
  } while (Date.now() < deadline);
  throw new Error("等待超时：" + label);
}

function textIs(selector, value) {
  return page.waitForFunction(([sel, text]) => document.querySelector(sel)?.textContent === text, [selector, value]);
}
const dayCell = date => '[data-date="' + date + '"]';
const click = selector => page.locator(selector).click();
const back = async () => { await click("#back-day"); await page.locator("#month-title").waitFor(); };
const manage = async () => { await click("#nav-manage"); await page.locator("#manage-title").waitFor(); };
const calendar = async () => { await click("#nav-calendar"); await page.locator("#month-title").waitFor(); };
const last = data => data.backups.at(-1);
const passed = label => console.log("✓", label);

async function modification(operation, action) {
  const before = await state();
  const pair = operation === "import" || operation === "restore";
  await action();
  const after = await until(async () => {
    const current = await state();
    return last(current).version > last(before).version && current;
  }, operation);
  assert.equal(last(after).version, last(before).version + (pair ? 2 : 1));
  assert.equal(last(after).operation, operation);
  assert.equal(last(after).schemaVersion, 1);
  assert.ok(Number.isFinite(Date.parse(last(after).backedUpAt)));
  assert.deepEqual(last(after).ledger, after.book);
  assert.equal(after.backups.length, Math.min(10, before.backups.length + (pair ? 2 : 1)));
  if (pair) {
    assert.equal(after.backups.at(-2).operation, operation === "import" ? "beforeImport" : "beforeRestore");
    assert.deepEqual(after.backups.at(-2).ledger, before.book);
  }
  return after;
}

async function add(amount, note = "") {
  await page.locator("#expense-amount").fill(amount);
  await page.locator("#expense-note").fill(note);
  return modification("add", () => click("#add-expense"));
}
async function remove(id) {
  return modification("delete", () => click('button[data-id="' + id + '"]'));
}
async function fileFrom(button) {
  const [download] = await Promise.all([page.waitForEvent("download"), click(button)]);
  assert.equal(await download.failure(), null);
  return {name: download.suggestedFilename(), bytes: await readFile(await download.path())};
}
async function selectJSON(bytes) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), click("#import-json")]);
  await chooser.setFiles({name: "roundtrip.json", mimeType: "application/json", buffer: bytes});
}
async function importJSON(bytes) {
  return modification("import", async () => { await selectJSON(bytes); await click("#confirm-action"); });
}
async function screenshot(name) {
  if (!process.env.MQ_SCREENSHOTS) return;
  await mkdir(process.env.MQ_SCREENSHOTS, {recursive: true});
  await page.screenshot({path: path.join(process.env.MQ_SCREENSHOTS, name + ".png"), fullPage: true});
}
async function stopServer() {
  if (!server.listening) return;
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

try {
  await launch();
  const initial = await state();
  assert.equal(initial.book.startDate, jan);
  assert.equal(initial.book.expenses.length, 0);
  assert.equal(last(initial).operation, "init");
  await textIs("#available-value", "200");
  await textIs(dayCell(jan) + " .cell-amount", "+200");
  assert.equal(await page.locator(dayCell(jan)).evaluate(el => getComputedStyle(el).backgroundColor), "rgb(198, 243, 220)");
  passed("首次启用按香港日期起算，零消费日为绿色 +200");

  await click(dayCell(jan));
  let data = await add("86.33", janNote);
  await textIs("#day-remaining", "113.67");
  await back(); await textIs("#available-value", "113.67");
  await click(dayCell(jan));
  data = await add("168.67", "晚饭");
  assert.equal(data.book.expenses.length, 2);
  assert.notEqual(data.book.expenses[0].id, data.book.expenses[1].id);
  await textIs("#day-spent", "255");
  await textIs("#day-remaining", "−55");
  await back();
  await textIs(dayCell(jan) + " .cell-amount", "−55");
  assert.equal(await page.locator(dayCell(jan)).evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 173, 173)");
  await textIs("#available-value", "−55");
  assert.equal(await page.locator("#available-money").evaluate(el => getComputedStyle(el).color), "rgb(196, 20, 20)");
  assert.equal(await page.locator("#budget-track").getAttribute("aria-valuenow"), "0");
  await click(dayCell(jan)); await remove(data.book.expenses[1].id); await textIs("#day-remaining", "113.67");
  passed("86.33 的余额、两笔独立记录、超支红色及删除回算");

  data = await add("13.67");
  const smallId = data.book.expenses.at(-1).id;
  await back(); await textIs("#available-value", "100");
  assert.equal(await page.locator("#budget-fill").evaluate(el => el.style.width), "50%");
  assert.equal(await page.locator("#budget-fill").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(232, 194, 12)");
  await click(dayCell(jan)); data = await add("100");
  await back(); await textIs("#available-value", "0");
  assert.equal(await page.locator("#budget-fill").evaluate(el => el.style.width), "0%");
  assert.equal(await page.locator("#budget-fill").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(239, 36, 36)");
  assert.equal(await page.locator("#budget-track").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 221, 221)");
  await click(dayCell(jan)); await remove(data.book.expenses.at(-1).id); await remove(smallId);
  await back(); await click("#next-month"); await textIs("#available-value", "113.67");
  await click(dayCell(feb)); await add("40.25", febNote); await textIs("#remaining-label", "预计当日剩余");
  await back(); await textIs(dayCell(feb) + " .cell-amount", "+159.75");
  assert.equal(await page.locator(dayCell(feb)).evaluate(el => getComputedStyle(el).backgroundColor), "rgb(244, 244, 245)");
  await textIs("#available-value", "113.67");
  passed("进度条黄色 50%、红色零槽，未来灰格可预记且切月不改变累计");

  await manage();
  await textIs("#offline-status", "离线缓存已就绪");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.locator("#budget-amount").fill("250");
  await page.locator("#budget-from").fill(feb);
  await modification("budget", () => click("#save-budget"));
  await calendar(); await textIs(dayCell(feb) + " .cell-amount", "+209.75"); await textIs("#available-value", "113.67");
  await click("#prev-month"); await textIs(dayCell(jan) + " .cell-amount", "+113.67");
  await page.clock.setFixedTime(new Date("2028-01-31T16:00:00.000Z"));
  await textIs("#available-value", "323.42");
  await textIs("#month-title", "2028年 2月");
  assert.equal(await page.locator("#budget-fill").evaluate(el => el.style.width), "100%");
  await page.clock.setFixedTime(new Date("2028-02-01T16:00:01Z"));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await textIs("#available-value", "573.42");
  await textIs(dayCell(second) + " .cell-amount", "+250");
  await manage(); await page.locator("#budget-from").fill(jan);
  assert.equal(await page.locator("#budget-from").evaluate(el => el.validity.rangeUnderflow), true);
  await calendar(); await click("#prev-month"); await textIs(dayCell(jan) + " .cell-amount", "+113.67");
  passed("页面跨香港午夜、跨月累计、未来记录生效和历史预算保护");

  await manage();
  const monthCSV = await fileFrom("#export-month");
  const allCSV = await fileFrom("#export-all");
  assert.ok(monthCSV.name.includes("2028-01"));
  assert.deepEqual([...monthCSV.bytes.subarray(0, 3)], [239, 187, 191]);
  assert.ok(monthCSV.bytes.toString().includes('"午饭,""菜""\n加汤","86.33","HKD"'));
  assert.ok(!monthCSV.bytes.toString().includes(febNote));
  assert.ok(allCSV.bytes.toString().includes('"\'' + febNote + '","40.25","HKD"'));
  const json = await fileFrom("#export-json");
  const exported = fromBackup(json.bytes.toString());
  assert.deepEqual(exported, (await state()).book);
  await calendar(); await click(dayCell(jan)); await remove(exported.expenses[0].id);
  await page.reload(); await textIs("#day-spent", "0");
  await manage(); await importJSON(json.bytes); data = await importJSON(json.bytes);
  assert.deepEqual(data.book, exported);
  const corrupt = JSON.parse(json.bytes.toString());
  corrupt.ledger.expenses.push(corrupt.ledger.expenses[0]);
  await selectJSON(Buffer.from(JSON.stringify(corrupt)));
  await page.locator("#error-box").waitFor();
  assert.match(await page.locator("#error-text").innerText(), /重复/);
  assert.deepEqual(await state(), data);
  await click("#close-error");
  passed("刷新持久化、两种 CSV 实际下载、完整 JSON 导出导入、重复和损坏数据保护");

  await click("#history summary");
  const source = data.backups.find(snapshot => snapshot.operation === "delete");
  const restoreButton = '[data-version="' + source.version + '"]';
  await click(restoreButton); await click('button[value="cancel"]');
  assert.deepEqual(await state(), data);
  data = await modification("restore", async () => { await click(restoreButton); await click("#confirm-action"); });
  assert.deepEqual(data.book, source.ledger);
  const undo = data.backups.at(-2);
  data = await modification("restore", async () => { await click('[data-version="' + undo.version + '"]'); await click("#confirm-action"); });
  assert.deepEqual(data.book, exported);
  assert.equal(data.backups.length, 10);
  passed("逐次写入完整快照、最近十版轮换、取消恢复、指定恢复及撤回误恢复");

  await calendar(); await click(dayCell(jan));
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name !== "backups") return original.apply(this, args);
      IDBObjectStore.prototype.add = original;
      throw new DOMException("模拟备份空间不足", "QuotaExceededError");
    };
  });
  await page.locator("#expense-amount").fill("1"); await click("#add-expense");
  await page.locator("#error-box").waitFor();
  assert.match(await page.locator("#error-text").innerText(), /保存失败.*空间不足/);
  assert.equal(await page.locator("#expense-amount").inputValue(), "1");
  assert.deepEqual(await state(), data);
  await click("#close-error"); await back();
  passed("快照写入失败时账本回滚，输入保留并提示失败");

  await click(dayCell(jan));
  const other = await context.newPage();
  await other.goto(url + "#day/" + jan);
  await Promise.all([page.locator("#expense-amount").fill("0.01"), other.locator("#expense-amount").fill("0.02")]);
  await Promise.all([click("#add-expense"), other.locator("#add-expense").click()]);
  await textIs("#day-spent", "86.36");
  await other.waitForFunction(() => document.getElementById("day-spent").textContent === "86.36");
  data = await state();
  assert.equal(data.book.expenses.length, 4);
  await other.close();
  await context.close(); context = null;
  await stopServer();
  await launch(true);
  assert.deepEqual((await state()).book, data.book);
  await textIs("#available-value", "573.39");
  await click(dayCell(second)); data = await add("1.23", "离线消费"); await textIs("#day-remaining", "248.77");
  await back(); await textIs("#available-value", "572.16");
  await click(dayCell(second)); await remove(data.book.expenses.at(-1).id); await back();
  await manage(); assert.ok((await fileFrom("#export-all")).bytes.toString().includes("86.33"));
  assert.deepEqual(fromBackup((await fileFrom("#export-json")).bytes.toString()), (await state()).book);
  await page.reload(); await textIs("#offline-status", "离线缓存已就绪");
  passed("并发写入、关闭浏览器后保留账本、关闭服务器且禁止网络后冷启动/记账/删除/导出");

  for (const width of [320, 375, 390, 430, 1280]) {
    await page.setViewportSize({width, height: width === 320 ? 568 : 844});
    await calendar();
    for (const view of ["calendar", "day", "manage"]) {
      if (view === "day") await click(dayCell(feb));
      if (view === "manage") await manage();
      const metrics = await page.evaluate(() => [document.documentElement.scrollWidth, document.body.scrollWidth, window.innerWidth]);
      assert.ok(metrics.every(value => value <= width + 1), view + " overflow at " + width + ": " + metrics);
      if (width === 390 || (width === 1280 && view === "calendar")) await screenshot(view + "-" + width);
    }
  }
  assert.deepEqual(errors, []);
  passed("320/375/390/430 像素手机及 1280 像素桌面，三个页面没有横向溢出");
  console.log("浏览器", context.browser()?.version(), "全部验收通过。");
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(await page.evaluate(async () => ({
      page: location.hash, status: document.getElementById("offline-status").textContent,
      storageError: document.getElementById("error-box").hidden ? null : document.getElementById("error-text").textContent,
      registrations: (await navigator.serviceWorker.getRegistrations()).map(r => [r.scope, r.active?.state, r.installing?.state]),
    })));
  }
  throw error;
} finally {
  if (context) await context.close();
  await stopServer();
  if (path.dirname(path.resolve(profile)) === tempRoot && path.basename(profile).startsWith("money-quest-qa-")) {
    await rm(profile, {recursive: true, force: true, maxRetries: 3, retryDelay: 150});
  }
}

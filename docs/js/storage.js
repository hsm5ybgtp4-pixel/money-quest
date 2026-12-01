import {emptyLedger, hongKongDate, SCHEMA_VERSION, validateLedger} from "./ledger.js";

// GitHub Pages 的不同仓库可能共用 origin，账本与通知按应用目录隔离。
export const storeName = "money-quest:" + new URL("../", import.meta.url).pathname;
export const HISTORY_LIMIT = 10;
export const operationNames = {
  init: "开始记账", add: "新增消费", delete: "删除消费", budget: "修改预算",
  restore: "恢复备份", import: "导入备份", beforeRestore: "恢复前的账本", beforeImport: "导入前的账本",
};

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(storeName, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("state");
      db.createObjectStore("backups", {keyPath: "version", autoIncrement: true});
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("请先关闭其他 Money Quest 标签页，再重试。"));
    };
  });
}

function transaction(db, names, mode, work) {
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(names, mode, {durability: "strict"}); }
    catch (error) {
      if (!(error instanceof TypeError) && error.name !== "NotSupportedError") throw error;
      tx = db.transaction(names, mode);
    }
    let result;
    let cause;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(cause || tx.error || new Error("存储事务已中止。"));
    tx.onerror = event => { cause ||= event.target.error; };
    const guard = callback => {
      try { callback(); }
      catch (error) { cause = error; tx.abort(); }
    };
    // 在 IDB 请求回调内连续安排工作，避免 Safari 在等待异步任务时自动提交事务。
    const read = (request, next) => {
      request.onsuccess = () => guard(() => next(request.result));
    };
    guard(() => work(tx, read, value => { result = value; }));
  });
}

function addSnapshot(store, operation, ledger) {
  store.add({schemaVersion: SCHEMA_VERSION, backedUpAt: new Date().toISOString(), operation, ledger});
}

function trimHistory(store, read) {
  read(store.getAllKeys(), versions => {
    for (const key of versions.slice(0, Math.max(0, versions.length - HISTORY_LIMIT))) store.delete(key);
  });
}

export function initialize(db) {
  return transaction(db, ["state", "backups"], "readwrite", (tx, read, done) => {
    const state = tx.objectStore("state");
    read(state.get("current"), saved => {
      if (saved !== undefined) return done(validateLedger(saved));
      const initial = emptyLedger(hongKongDate());
      state.add(initial, "current");
      addSnapshot(tx.objectStore("backups"), "init", initial);
      done(initial);
    });
  });
}

export function readLedger(db) {
  return transaction(db, ["state"], "readonly", (tx, read, done) => {
    read(tx.objectStore("state").get("current"), ledger => {
      if (!ledger) throw new Error("找不到本地账本，请重新打开应用。");
      done(ledger);
    });
  });
}

// 每个写操作在同一事务内读取最新版本、写账本、写快照及裁剪历史。
export function writeLedger(db, operation, update, restoreVersion = null) {
  return transaction(db, ["state", "backups"], "readwrite", (tx, read, done) => {
    const state = tx.objectStore("state");
    const backups = tx.objectStore("backups");
    read(state.get("current"), current => {
      if (!current) throw new Error("找不到要修改的账本。");
      const commit = next => {
        if (operation === "restore") addSnapshot(backups, "beforeRestore", current);
        if (operation === "import") addSnapshot(backups, "beforeImport", current);
        state.put(next, "current");
        addSnapshot(backups, operation, next);
        trimHistory(backups, read);
        done(next);
      };
      if (operation === "restore") {
        read(backups.get(restoreVersion), backup => {
          if (!backup || backup.schemaVersion !== SCHEMA_VERSION) throw new Error("该备份已轮换或版本无效，请重新选择。");
          commit(validateLedger(backup.ledger));
        });
      } else {
        commit(update(current));
      }
    });
  });
}

export function listBackups(db) {
  return transaction(db, ["backups"], "readonly", (tx, read, done) => {
    read(tx.objectStore("backups").getAll(), all => {
      done(all.reverse().map(({version, operation, backedUpAt, ledger}) => ({
        version, operation, backedUpAt, count: ledger.expenses.length,
      })));
    });
  });
}

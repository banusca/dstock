/*
 * Run history, stored in the browser (IndexedDB), grouped by input.
 *
 * Runs are keyed by the grid fingerprint (see dataset.js), so loading the same
 * stock data again shows its earlier runs, whatever the file is called.
 *
 * Object stores:
 *   runs      { id, inputKey, fileName, createdAt, settings, stats }   (small, listed)
 *   payloads  { id, from, to, total, osa, count, prod, qty }           (transfers, typed arrays)
 * Transfers are stored as store/product indices into the grid's sorted names,
 * which the fingerprint guarantees are the same whenever the key matches.
 */
(function (dstock) {
  "use strict";

  const req = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const done = tx => new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });

  class History {
    constructor(db) { this.db = db; }

    /** Open (or create) the database. Resolves to null if the browser has no usable IndexedDB. */
    static async open(name = "dstock") {
      if (!window.indexedDB) return null;
      try {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => {
          const db = open.result;
          const runs = db.createObjectStore("runs", { keyPath: "id", autoIncrement: true });
          runs.createIndex("byInput", "inputKey");
          db.createObjectStore("payloads", { keyPath: "id" });
        };
        return new History(await req(open));
      } catch (e) {
        console.warn("History unavailable:", e);
        return null;
      }
    }

    static async destroy(name) {
      await req(indexedDB.deleteDatabase(name));
    }

    close() { this.db.close(); }

    /** Save a finished run. Returns its id. */
    async save({ grid, fileName, settings, result, durationMs }) {
      const sIdx = new Map(grid.stores.map((s, i) => [s, i])), pIdx = new Map(grid.products.map((p, i) => [p, i]));
      const T = result.transfers.length;
      const payload = {
        from: new Int32Array(T), to: new Int32Array(T), total: new Int32Array(T), osa: new Int32Array(T),
        count: new Int32Array(T), prod: new Int32Array(result.lines), qty: new Int32Array(result.lines),
      };
      let k = 0;
      result.transfers.forEach((t, i) => {
        payload.from[i] = sIdx.get(t.from); payload.to[i] = sIdx.get(t.to);
        payload.total[i] = t.total; payload.osa[i] = t.osa; payload.count[i] = t.products.length;
        for (const p of t.products) { payload.prod[k] = pIdx.get(p.product); payload.qty[k] = p.quant; k++; }
      });
      const run = {
        inputKey: grid.key, fileName, createdAt: Date.now(),
        settings: { minProducts: settings.minProducts, maxTo: settings.maxTo, secure: [...settings.secure], destock: [...settings.destock] },
        stats: {
          transfers: T, units: result.units, lines: result.lines, threads: result.threads, durationMs,
          osaBefore: result.osaBefore, osaAfter: result.osaAfter, osaIncrease: result.osaIncrease,
        },
      };
      const tx = this.db.transaction(["runs", "payloads"], "readwrite");
      const id = await req(tx.objectStore("runs").add(run));
      tx.objectStore("payloads").put({ id, ...payload });
      await done(tx);
      return id;
    }

    /** Runs for one input, newest first (without their transfers). */
    async list(inputKey) {
      const tx = this.db.transaction("runs");
      const runs = await req(tx.objectStore("runs").index("byInput").getAll(inputKey));
      return runs.sort((a, b) => b.createdAt - a.createdAt);
    }

    async get(id) {
      return req(this.db.transaction("runs").objectStore("runs").get(id));
    }

    /** The transfers of a saved run, expanded against the grid it was made from. */
    async transfers(id, grid) {
      const p = await req(this.db.transaction("payloads").objectStore("payloads").get(id));
      if (!p) return null;
      const out = [];
      let k = 0;
      for (let i = 0; i < p.from.length; i++) {
        const products = new Array(p.count[i]);
        for (let j = 0; j < p.count[i]; j++, k++) products[j] = { product: grid.products[p.prod[k]], quant: p.qty[k] };
        out.push({ from: grid.stores[p.from[i]], to: grid.stores[p.to[i]], total: p.total[i], osa: p.osa[i], products });
      }
      return out;
    }

    async remove(id) {
      const tx = this.db.transaction(["runs", "payloads"], "readwrite");
      tx.objectStore("runs").delete(id);
      tx.objectStore("payloads").delete(id);
      await done(tx);
    }

    async clear(inputKey) {
      for (const run of await this.list(inputKey)) await this.remove(run.id);
    }
  }

  dstock.History = History;
})(window.dstock = window.dstock || {});

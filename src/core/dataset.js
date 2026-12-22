/*
 * Stock data.
 *
 * Dataset  the rows as loaded (and edited), held as typed-array columns plus
 *          name dictionaries, so millions of rows stay compact.
 * Grid     a dense store x product view built from a Dataset, used by the
 *          optimiser and the stock matrix. Names are sorted; cell = s * P + p.
 *
 * CSV format: Store, Product, Stock, Optim[, Type]
 *   - a "Store, Product, ..." header line is skipped wherever it appears
 *   - blank lines are skipped, fields are trimmed, quoted fields are supported
 *   - Stock and Optim must be integers; a repeated store/product keeps the last row
 */
(function (dstock) {
  "use strict";

  const COLS = ["store", "product", "has", "needs", "type"];

  class Dataset {
    constructor(capacity = 16) {
      this.n = 0;
      for (const k of COLS) this[k] = new Int32Array(capacity);
      this.dicts = { stores: newDict(), products: newDict(), types: newDict() };
    }

    /** Index of a name in a dictionary ("stores", "products", "types"), adding it if new. */
    id(dict, name) {
      const d = this.dicts[dict];
      let i = d.map.get(name);
      if (i === undefined) { i = d.names.length; d.map.set(name, i); d.names.push(name); }
      return i;
    }

    name(dict, i) { return this.dicts[dict].names[i]; }

    push(store, product, has, needs, type) {
      if (this.n === this.store.length) {
        for (const k of COLS) { const b = new Int32Array(this.n * 2 + 16); b.set(this[k]); this[k] = b; }
      }
      const i = this.n++;
      this.store[i] = this.id("stores", store);
      this.product[i] = this.id("products", product);
      this.has[i] = has; this.needs[i] = needs;
      this.type[i] = this.id("types", type);
      return i;
    }

    remove(i) {
      for (const k of COLS) this[k].copyWithin(i, i + 1, this.n);
      this.n--;
    }
  }

  function newDict() { return { map: new Map(), names: [] }; }

  class ParseError extends Error {}

  /**
   * Parse CSV bytes in parallel: the buffer is cut at line breaks into one
   * chunk per worker, each worker parses its chunk, then the chunks are merged.
   */
  async function parseCsv(buffer) {
    const bytes = new Uint8Array(buffer), len = bytes.length;
    const wanted = Math.max(1, Math.min(dstock.pool.CORES, Math.ceil(len / (2 << 20))));
    const cuts = [0];
    for (let k = 1; k < wanted; k++) {
      let c = Math.max(cuts[cuts.length - 1], Math.floor(k * len / wanted));
      while (c < len && bytes[c] !== 10) c++;
      if (c < len) c++;
      if (c > cuts[cuts.length - 1] && c < len) cuts.push(c);
    }
    cuts.push(len);
    const chunks = cuts.length - 1;

    const parts = await dstock.pool.withWorkers(chunks, workers => Promise.all(
      workers.length === chunks
        ? workers.map((w, k) => { const b = buffer.slice(cuts[k], cuts[k + 1]); return w.call({ cmd: "parse", buf: b }, [b]); })
        : [workers[0].call({ cmd: "parse", buf: buffer.slice(0) })]));

    let lineOffset = 0;
    for (const p of parts) {
      if (p.error) throw new ParseError(`Line ${lineOffset + p.line}: ${p.error}`);
      lineOffset += p.lines;
    }
    const total = parts.reduce((a, p) => a + p.n, 0);
    if (!total) throw new ParseError("No stock rows found in file");

    const ds = new Dataset(total);
    let o = 0;
    for (const p of parts) {
      const rs = p.stores.map(v => ds.id("stores", v));
      const rp = p.products.map(v => ds.id("products", v));
      const rt = p.types.map(v => ds.id("types", v));
      for (let i = 0; i < p.n; i++) {
        ds.store[o + i] = rs[p.store[i]];
        ds.product[o + i] = rp[p.product[i]];
        ds.type[o + i] = rt[p.type[i]];
      }
      ds.has.set(p.has, o);
      ds.needs.set(p.needs, o);
      o += p.n;
    }
    ds.n = total;
    return ds;
  }

  /** Dense store x product grid. Empty store/product names are ignored. */
  function buildGrid(ds) {
    const used = (col, dict) => {
      const names = ds.dicts[dict].names, mark = new Uint8Array(names.length);
      for (let i = 0; i < ds.n; i++) mark[col[i]] = 1;
      const sorted = names.filter((v, i) => mark[i] && v !== "").sort(compareNames);
      const pos = new Map(sorted.map((v, i) => [v, i]));
      return { sorted, remap: Int32Array.from(names, v => (pos.has(v) ? pos.get(v) : -1)) };
    };
    const S = used(ds.store, "stores"), Pr = used(ds.product, "products");
    const N = S.sorted.length, P = Pr.sorted.length;
    const has = new Int32Array(N * P), needs = new Int32Array(N * P), present = new Uint8Array(N * P);
    for (let i = 0; i < ds.n; i++) {
      const s = S.remap[ds.store[i]], p = Pr.remap[ds.product[i]];
      if (s < 0 || p < 0) continue;
      const c = s * P + p; // a repeated store/product keeps the last row
      has[c] = ds.has[i]; needs[c] = ds.needs[i]; present[c] = 1;
    }
    const grid = { stores: S.sorted, products: Pr.sorted, N, P, has, needs, present };
    grid.key = fingerprint(grid);
    return grid;
  }

  /** Plain code-unit order (like Go's string comparison for ASCII names). */
  function compareNames(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  /**
   * Content fingerprint of a grid: the same stock data gives the same key,
   * whatever the file name, row order or formatting. Used to group history.
   */
  function fingerprint(g) {
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    const mix = v => {
      h1 = Math.imul(h1 ^ v, 0x01000193);
      h2 = Math.imul(h2 ^ v, 0x5bd1e995); h2 ^= h2 >>> 15;
    };
    const mixStr = s => { mix(s.length); for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i)); };
    mix(g.N); mix(g.P);
    g.stores.forEach(mixStr);
    g.products.forEach(mixStr);
    for (let i = 0; i < g.has.length; i++) {
      if (!g.present[i]) { mix(-1); continue; }
      mix(g.has[i]); mix(g.needs[i]);
    }
    const hex = v => (v >>> 0).toString(16).padStart(8, "0");
    return hex(h1) + hex(h2);
  }

  /** Share of present store/product cells with stock > 0. */
  function availability(has, present) {
    let inStock = 0, total = 0;
    for (let i = 0; i < has.length; i++) if (present[i]) { total++; if (has[i] > 0) inStock++; }
    return { inStock, total, pct: total ? inStock * 100 / total : 0 };
  }

  dstock.data = { Dataset, ParseError, parseCsv, buildGrid, fingerprint, availability, compareNames };
})(window.dstock = window.dstock || {});

/*
 * Code that runs inside each Web Worker.
 *
 * The function is turned into a Blob URL by pool.js, so it must be fully
 * self-contained: it cannot use anything defined outside its own body.
 *
 * Jobs:
 *   parse     parse one chunk of a CSV file into columns + local name lists
 *   init      receive this worker's slice of the products (all stores)
 *   evalRows  score store pairs (a -> b) on this slice, for a range of senders
 *   step      apply a transfer a -> b and return the score changes it caused
 */
(function (dstock) {
  "use strict";

  dstock.workerMain = function workerMain(self) {
    /* ------------------------------------------------------------ parsing */

    function splitCsvLine(line) {
      if (line.indexOf('"') < 0) return line.split(",").map(s => s.trim());
      const out = []; let cur = ""; let quoted = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quoted) {
          if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (c === '"') quoted = false;
          else cur += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") { out.push(cur); cur = ""; }
        else cur += c;
      }
      out.push(cur);
      return out.map(s => s.trim());
    }

    const INTEGER = /^[+-]?\d+$/;
    function toInt(s, what, line) {
      const v = INTEGER.test(s) ? parseInt(s, 10) : NaN;
      if (!(v >= -2147483648 && v <= 2147483647)) throw { line, msg: `${what} "${s}" is not a valid integer` };
      return v;
    }

    function parseChunk(text) {
      const dict = () => ({ map: new Map(), names: [] });
      const stores = dict(), products = dict(), types = dict();
      const id = (d, v) => { let i = d.map.get(v); if (i === undefined) { i = d.names.length; d.map.set(v, i); d.names.push(v); } return i; };

      let cap = Math.max(16, (text.length / 16) | 0), n = 0;
      const cols = { store: 0, product: 0, has: 0, needs: 0, type: 0 };
      for (const k in cols) cols[k] = new Int32Array(cap);

      let pos = 0, line = 0;
      while (pos < text.length) {
        let end = text.indexOf("\n", pos); if (end < 0) end = text.length;
        let lineEnd = end; if (lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
        const raw = text.substring(pos, lineEnd);
        pos = end + 1; line++;
        if (!raw.trim()) continue;
        const f = splitCsvLine(raw);
        if (f[0] === "Store" && f[1] === "Product") continue; // header line
        if (f.length < 4) throw { line, msg: `expected at least 4 columns, got ${f.length}` };
        if (n === cap) {
          cap *= 2;
          for (const k in cols) { const b = new Int32Array(cap); b.set(cols[k]); cols[k] = b; }
        }
        cols.has[n] = toInt(f[2], "stock", line);
        cols.needs[n] = toInt(f[3], "optim", line);
        cols.store[n] = id(stores, f[0]);
        cols.product[n] = id(products, f[1]);
        cols.type[n] = id(types, f[4] || "");
        n++;
      }
      const out = { n, lines: line, stores: stores.names, products: products.names, types: types.names };
      for (const k in cols) out[k] = cols[k].slice(0, n);
      return out;
    }

    /* ------------------------------------------------------------ scoring */

    // This worker's slice: products [P0, P0 + L) for all N stores.
    // Store-major layout: cell = store * L + product. sur = has - needs.
    let N = 0, L = 0, P0 = 0, has = null, sur = null, idx = null;

    // indices of the products where store s has a surplus
    function surplusIdx(s) {
      let k = 0; const o = s * L;
      for (let p = 0; p < L; p++) if (sur[o + p] > 0) idx[k++] = p;
      return k;
    }

    // score a -> b over the k surplus products of a
    function evalPair(a, b, k, tot, osa, i) {
      let t = 0, o = 0; const oa = a * L, ob = b * L;
      for (let j = 0; j < k; j++) {
        const p = idx[j], sb = sur[ob + p];
        if (sb < 0) { const sa = sur[oa + p]; t += sa < -sb ? sa : -sb; if (has[ob + p] === 0) o++; }
      }
      tot[i] = t; osa[i] = o;
    }

    function step(a, b) {
      // Only the moved products change, so return per-pair score DELTAS from those alone.
      // Layout of tot/osa: [row a: a->x | col a: x->a | row b: b->x | col b: x->b], each N long.
      // Pair a->b lives in row a and b->a in row b; col a / col b leave x = a, b at 0.
      const oa = a * L, ob = b * L;
      const tot = new Int32Array(4 * N), osa = new Int32Array(4 * N);
      const RA = 0, CA = N, RB = 2 * N, CB = 3 * N;
      // add (new - old) contribution of one product to pair index i
      const acc = (i, s1o, s2o, h2o, s1n, s2n, h2n) => {
        if (s1o > 0 && s2o < 0) { tot[i] -= s1o < -s2o ? s1o : -s2o; if (h2o === 0) osa[i]--; }
        if (s1n > 0 && s2n < 0) { tot[i] += s1n < -s2n ? s1n : -s2n; if (h2n === 0) osa[i]++; }
      };
      const prods = [], quants = [];
      for (let p = 0; p < L; p++) {
        const saO = sur[oa + p], sbO = sur[ob + p];
        if (!(sbO < 0 && saO > 0)) continue;
        const haO = has[oa + p], hbO = has[ob + p];
        const n = saO < -sbO ? saO : -sbO;
        const saN = saO - n, sbN = sbO + n, haN = haO - n, hbN = hbO + n;
        has[ob + p] = hbN; sur[ob + p] = sbN; has[oa + p] = haN; sur[oa + p] = saN;
        prods.push(P0 + p); quants.push(n);
        for (let x = 0; x < N; x++) {
          if (x === a || x === b) continue;
          const sx = sur[x * L + p], hx = has[x * L + p];
          acc(RA + x, saO, sx, hx, saN, sx, hx);
          acc(CA + x, sx, saO, haO, sx, saN, haN);
          acc(RB + x, sbO, sx, hx, sbN, sx, hx);
          acc(CB + x, sx, sbO, hbO, sx, sbN, hbN);
        }
        acc(RA + b, saO, sbO, hbO, saN, sbN, hbN);
        acc(RB + a, sbO, saO, haO, sbN, saN, haN);
      }
      return { prods: Int32Array.from(prods), quants: Int32Array.from(quants), tot, osa };
    }

    /* ------------------------------------------------------------ messages */

    self.onmessage = e => {
      const m = e.data;
      switch (m.cmd) {
        case "parse": {
          let r;
          try { r = parseChunk(new TextDecoder("utf-8").decode(m.buf)); }
          catch (err) { self.postMessage({ error: err.msg || String(err), line: err.line || 0 }); return; }
          self.postMessage(r, [r.store.buffer, r.product.buffer, r.has.buffer, r.needs.buffer, r.type.buffer]);
          return;
        }
        case "init":
          N = m.N; L = m.L; P0 = m.P0; has = m.has; sur = m.sur; idx = new Int32Array(L);
          self.postMessage({ ok: true });
          return;
        case "evalRows": {
          const rows = m.a1 - m.a0;
          const tot = new Int32Array(rows * N), osa = new Int32Array(rows * N);
          for (let a = m.a0; a < m.a1; a++) {
            const k = surplusIdx(a);
            if (k) for (let b = 0; b < N; b++) if (b !== a) evalPair(a, b, k, tot, osa, (a - m.a0) * N + b);
          }
          self.postMessage({ tot, osa }, [tot.buffer, osa.buffer]);
          return;
        }
        case "step": {
          const r = step(m.a, m.b);
          self.postMessage(r, [r.prods.buffer, r.quants.buffer, r.tot.buffer, r.osa.buffer]);
          return;
        }
      }
    };
  };
})(window.dstock = window.dstock || {});

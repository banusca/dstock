/*
 * The optimiser.
 *
 * Greedy, one transfer at a time:
 *   1. For every store pair a -> b, a can send min(a's surplus, b's shortfall)
 *      of each product. Score = 0.99 x (products b has none of) + 0.01 x units.
 *   2. Skip pairs that are not allowed: a has used its maxTo destinations,
 *      a already sent to b, fewer than minProducts units, or (while priority
 *      mode is on) neither a is a de-stock store nor b a secure-stock store.
 *   3. Take the highest score; ties go to the alphabetically first "a-b".
 *   4. Apply it and repeat, until nothing qualifies or stores x maxTo transfers.
 *      Priority mode ends when no priority transfer is left.
 *
 * Doing this naively re-scores every pair every round. Instead:
 *   - a pair's score depends only on its two stores, and a transfer a -> b
 *     only changes a and b, so only pairs touching a or b are updated;
 *   - those scores are sums over products and only the moved products changed,
 *     so each is updated by (new - old) for the moved products alone;
 *   - the products are split over Web Workers and their partial sums added.
 * The result is identical to the naive algorithm (see tests/).
 */
(function (dstock) {
  "use strict";

  class Cancelled extends Error {}

  /**
   * @param grid      from dstock.data.buildGrid
   * @param settings  { minProducts, maxTo, secure: [store], destock: [store] }
   * @param options   { threads, onProgress(phase, fraction, transfersSoFar), isCancelled() }
   */
  async function optimize(grid, settings, { threads = dstock.pool.CORES, onProgress = () => {}, isCancelled = () => false } = {}) {
    const { N, P, stores, products } = grid;

    return dstock.pool.withWorkers(Math.max(1, Math.min(threads, P)), async workers => {
      const W = workers.length;

      // hand every worker its product slice
      await Promise.all(workers.map((wk, w) => {
        const P0 = Math.floor(w * P / W), P1 = Math.floor((w + 1) * P / W), L = P1 - P0;
        const has = new Int32Array(N * L), sur = new Int32Array(N * L);
        for (let s = 0; s < N; s++) {
          has.set(grid.has.subarray(s * P + P0, s * P + P1), s * L);
          for (let p = 0; p < L; p++) sur[s * L + p] = has[s * L + p] - grid.needs[s * P + P0 + p];
        }
        return wk.call({ cmd: "init", N, L, P0, has, sur }, [has.buffer, sur.buffer]);
      }));

      // 1. score every pair once: TOT = units, OSA = products b has none of
      const TOT = new Int32Array(N * N), OSA = new Int32Array(N * N);
      const chunk = Math.max(1, Math.ceil(N / 20));
      for (let a0 = 0; a0 < N; a0 += chunk) {
        if (isCancelled()) throw new Cancelled();
        const a1 = Math.min(N, a0 + chunk);
        const parts = await Promise.all(workers.map(w => w.call({ cmd: "evalRows", a0, a1 })));
        for (const part of parts) {
          for (let i = 0, o = a0 * N; i < part.tot.length; i++) { TOT[o + i] += part.tot[i]; OSA[o + i] += part.osa[i]; }
        }
        onProgress("score", a1 / N);
      }

      // 2. greedy loop
      const maxTo = settings.maxTo > 0 ? settings.maxTo : 10;
      const minProducts = settings.minProducts > 0 ? settings.minProducts : 1;
      const secure = new Uint8Array(N), destock = new Uint8Array(N);
      stores.forEach((s, i) => { secure[i] = settings.secure.includes(s); destock[i] = settings.destock.includes(s); });
      let priority = settings.secure.length > 0 || settings.destock.length > 0;
      const avail = new Uint8Array(N * N).fill(1);
      for (let a = 0; a < N; a++) avail[a * N + a] = 0;
      const sent = new Int32Array(N);

      const eligible = i => {
        const a = (i / N) | 0, b = i - a * N;
        return avail[i] && sent[a] < maxTo && TOT[i] >= minProducts && (!priority || destock[a] || secure[b]);
      };
      // highest score wins; ties go to the smaller "from-to" name
      const better = (i, cur) => {
        if (cur < 0) return i;
        const si = OSA[i] * 0.99 + TOT[i] * 0.01, sc = OSA[cur] * 0.99 + TOT[cur] * 0.01;
        if (si !== sc) return si > sc ? i : cur;
        const ki = stores[(i / N) | 0] + "-" + stores[i % N], kc = stores[(cur / N) | 0] + "-" + stores[cur % N];
        return ki < kc ? i : cur;
      };
      // best allowed destination per sender, kept up to date incrementally
      const rowBest = new Int32Array(N).fill(-1);
      const scanRow = a => {
        let best = -1;
        if (sent[a] < maxTo) for (let b = 0, i = a * N; b < N; b++, i++) if (eligible(i)) best = better(i, best);
        rowBest[a] = best;
      };
      for (let a = 0; a < N; a++) scanRow(a);

      const hasAfter = grid.has.slice();
      const transfers = [];
      const limit = N * maxTo;
      let made = 0;
      while (made < limit) {
        if (isCancelled()) throw new Cancelled();
        let best = -1;
        for (let a = 0; a < N; a++) if (rowBest[a] >= 0) best = better(rowBest[a], best);
        if (best < 0) {
          if (priority) { priority = false; for (let a = 0; a < N; a++) scanRow(a); continue; }
          break;
        }
        const a = (best / N) | 0, b = best % N;
        const transfer = { from: stores[a], to: stores[b], total: TOT[best], osa: OSA[best], products: [] };
        avail[best] = 0; sent[a]++;

        const parts = await Promise.all(workers.map(w => w.call({ cmd: "step", a, b })));
        const tot = new Int32Array(4 * N), osa = new Int32Array(4 * N);
        for (const part of parts) {
          for (let j = 0; j < part.prods.length; j++) {
            const p = part.prods[j], q = part.quants[j];
            transfer.products.push({ product: products[p], quant: q });
            hasAfter[a * P + p] -= q; hasAfter[b * P + p] += q;
          }
          for (let i = 0; i < 4 * N; i++) { tot[i] += part.tot[i]; osa[i] += part.osa[i]; }
        }
        // apply the score deltas (layout: see "step" in worker.js)
        for (let x = 0; x < N; x++) {
          if (x !== a) { TOT[a * N + x] += tot[x]; OSA[a * N + x] += osa[x]; }
          if (x !== b) { TOT[b * N + x] += tot[2 * N + x]; OSA[b * N + x] += osa[2 * N + x]; }
          if (x !== a && x !== b) {
            TOT[x * N + a] += tot[N + x]; OSA[x * N + a] += osa[N + x];
            TOT[x * N + b] += tot[3 * N + x]; OSA[x * N + b] += osa[3 * N + x];
          }
        }
        transfers.push(transfer);

        // refresh per-sender bests: rows a and b fully, other rows only at columns a and b
        scanRow(a); scanRow(b);
        for (let x = 0; x < N; x++) {
          if (x === a || x === b) continue;
          const ia = x * N + a, ib = x * N + b;
          if (rowBest[x] === ia || rowBest[x] === ib) { scanRow(x); continue; }
          if (sent[x] >= maxTo) continue;
          if (eligible(ia)) rowBest[x] = better(ia, rowBest[x]);
          if (eligible(ib)) rowBest[x] = better(ib, rowBest[x]);
        }
        made++;
        onProgress("optimise", made / limit, transfers.length);
      }

      return summarize(grid, hasAfter, transfers, workers[0].inline ? 0 : W);
    });
  }

  /** Result object shared by fresh runs and runs reopened from history. */
  function summarize(grid, hasAfter, transfers, threads) {
    const before = dstock.data.availability(grid.has, grid.present);
    const after = dstock.data.availability(hasAfter, grid.present);
    return {
      grid, hasAfter, transfers, threads,
      units: transfers.reduce((a, t) => a + t.total, 0),
      lines: transfers.reduce((a, t) => a + t.products.length, 0),
      osaBefore: before.pct, osaAfter: after.pct,
      osaIncrease: after.total ? (after.inStock - before.inStock) * 100 / after.total : 0,
    };
  }

  /** Rebuild the stock after a list of transfers (used when reopening a saved run). */
  function replay(grid, transfers) {
    const sIdx = new Map(grid.stores.map((s, i) => [s, i])), pIdx = new Map(grid.products.map((p, i) => [p, i]));
    const hasAfter = grid.has.slice();
    for (const t of transfers) {
      const a = sIdx.get(t.from) * grid.P, b = sIdx.get(t.to) * grid.P;
      for (const p of t.products) { const i = pIdx.get(p.product); hasAfter[a + i] -= p.quant; hasAfter[b + i] += p.quant; }
    }
    return hasAfter;
  }

  dstock.optimizer = { optimize, summarize, replay, Cancelled };
})(window.dstock = window.dstock || {});

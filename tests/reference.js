/*
 * Reference implementation: a direct, unoptimised port of the original Go
 * engine (opti.RunOpti from the first version of this project). It re-scores
 * every store pair over every product after each transfer.
 *
 * Slow, but simple enough to trust; the tests check that the real optimiser
 * (src/core/optimizer.js) gives exactly the same transfers.
 */
(function (dstock) {
  "use strict";

  /** { store: { product: { has, needs } } } from a grid (present cells only). */
  function toMatrix(grid) {
    const m = {};
    grid.stores.forEach((s, si) => {
      m[s] = {};
      grid.products.forEach((p, pi) => {
        const i = si * grid.P + pi;
        if (grid.present[i]) m[s][p] = { has: grid.has[i], needs: grid.needs[i] };
      });
    });
    return m;
  }

  function cloneMatrix(m) {
    const c = {};
    for (const s in m) { c[s] = {}; for (const p in m[s]) c[s][p] = { ...m[s][p] }; }
    return c;
  }

  function doExchangeItems(stock, s1, s2, alter) {
    let total = 0, osa = 0;
    const products = [];
    for (const product of Object.keys(stock[s1]).sort()) {
      const a = stock[s1][product];
      const b = stock[s2][product] || { has: 0, needs: 0 };
      if (b.has - b.needs < 0 && a.has - a.needs > 0) {
        const n = Math.min(a.has - a.needs, b.needs - b.has);
        if (b.has === 0 && n > 0) osa++;
        if (alter) {
          b.has += n; stock[s2][product] = b;
          a.has -= n;
          products.push({ product, quant: n });
        }
        total += n;
      }
    }
    return { from: s1, to: s2, products, total, osa };
  }

  const score = t => t.osa * 0.99 + t.total * 0.01;

  function determineBestTransfer(old, cand) {
    const so = score(old), sn = score(cand);
    if (sn > so) return cand;
    if (sn === so && old.from + "-" + old.to > cand.from + "-" + cand.to) return cand;
    return old;
  }

  function computeOSA(m) {
    let inStock = 0, total = 0;
    for (const s in m) for (const p in m[s]) { total++; if (m[s][p].has > 0) inStock++; }
    return { inStock, total };
  }

  function referenceOptimize(input, settings) {
    const stock = cloneMatrix(input);
    const stores = Object.keys(stock).sort();
    const maxTo = settings.maxTo > 0 ? settings.maxTo : 10;
    const minProducts = settings.minProducts > 0 ? settings.minProducts : 1;
    let priority = settings.secure.length > 0 || settings.destock.length > 0;

    const counter = {}, avail = {};
    for (const a of stores) { counter[a] = 0; avail[a] = {}; for (const b of stores) avail[a][b] = a !== b; }

    const transfers = [];
    let loops = 0;
    while (loops < stores.length * maxTo) {
      let best = { from: "", to: "", total: 0, osa: 0 };
      for (const a of stores) for (const b of stores) {
        if (!avail[a][b] || counter[a] >= maxTo) continue;
        if (priority && !(settings.destock.includes(a) || settings.secure.includes(b))) continue;
        const t = doExchangeItems(stock, a, b, false);
        if (t.total >= minProducts) best = determineBestTransfer(best, t);
      }
      if (best.total === 0) {
        if (priority) { priority = false; continue; }
        break;
      }
      avail[best.from][best.to] = false;
      counter[best.from]++;
      transfers.push(doExchangeItems(stock, best.from, best.to, true));
      loops++;
    }

    const before = computeOSA(input), after = computeOSA(stock);
    return { transfers, osaIncrease: after.total ? (after.inStock - before.inStock) * 100 / after.total : 0 };
  }

  dstock.reference = { toMatrix, optimize: referenceOptimize };
})(window.dstock = window.dstock || {});

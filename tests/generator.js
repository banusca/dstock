/*
 * Seeded random stock data. The same options always give the same CSV.
 */
(function (dstock) {
  "use strict";

  /** mulberry32: small, fast, seedable PRNG returning floats in [0, 1). */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const TYPES = ["Fast", "Medium", "Slow", "Inactive", "Special"];

  /**
   * CSV text for `stores` x `products`.
   *   density   share of store/product rows present (1 = every store has every product)
   *   maxStock  stock is 0..maxStock-1, with ~20% forced to 0 so transfers can raise availability
   *   maxOptim  target is 0..maxOptim-1
   */
  function generateCsv({ stores, products, seed = 1, density = 1, maxStock = 16, maxOptim = 11 }) {
    const r = rng(seed);
    const pad = (n, w) => String(n).padStart(w, "0");
    const chunks = ["Store, Product, Stock, Optim, Type\n"];
    let lines = [];
    for (let s = 1; s <= stores; s++) {
      const store = "Store" + pad(s, 3);
      for (let p = 1; p <= products; p++) {
        if (density < 1 && r() >= density) continue;
        let stock = Math.floor(r() * maxStock);
        if (r() < 0.2) stock = 0;
        const optim = Math.floor(r() * maxOptim);
        lines.push(`${store}, P${pad(p, 6)}, ${stock}, ${optim},${TYPES[Math.floor(r() * TYPES.length)]}`);
        if (lines.length === 100000) { chunks.push(lines.join("\n") + "\n"); lines = []; }
      }
    }
    if (lines.length) chunks.push(lines.join("\n") + "\n");
    return chunks.join("");
  }

  dstock.generator = { rng, generateCsv };
})(window.dstock = window.dstock || {});

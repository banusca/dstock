/* Test cases. Run by opening tests/index.html. */
(function (dstock) {
  "use strict";

  const { test, assert } = dstock.testing;
  const { parseCsv, buildGrid } = dstock.data;
  const { optimize, replay, Cancelled } = dstock.optimizer;

  const bytes = text => new TextEncoder().encode(text).buffer;
  const gridOf = async text => buildGrid(await parseCsv(bytes(text)));
  const NO_PRIORITY = { secure: [], destock: [] };
  /** comparable form of a transfer list (product order inside a transfer does not matter) */
  const signature = ts => JSON.stringify(ts.map(t => [t.from, t.to, t.total, t.osa, t.products.map(p => p.product + ":" + p.quant).sort()]));

  /* ------------------------------------------------------------ parsing */

  const view = g => ({ stores: g.stores, products: g.products, has: [...g.has], needs: [...g.needs], present: [...g.present] });

  test("CSV: header, BOM, CRLF, spaces", async () => {
    const g = await gridOf("\uFEFFStore, Product, Stock, Optim, Type\r\nA, x, 1, 2,T\r\nB, x, 3, 0,T\r\n");
    assert.deepEqual(view(g), { stores: ["A", "B"], products: ["x"], has: [1, 3], needs: [2, 0], present: [1, 1] });
  });

  test("CSV: quoted fields, blank lines, missing cells", async () => {
    const g = await gridOf('Store,Product,Stock,Optim\n"A, Inc", "y ""q""", 5, 1\n\n  \nA, z, 2, 2\n');
    assert.deepEqual(view(g), { stores: ["A", "A, Inc"], products: ['y "q"', "z"], has: [0, 2, 5, 0], needs: [0, 2, 1, 0], present: [0, 1, 1, 0] });
  });

  test("CSV: repeated row keeps the last one", async () => {
    const g = await gridOf("A, x, 1, 2\nA, x, 9, 9\n");
    assert.deepEqual([...g.has, ...g.needs], [9, 9]);
  });

  test("CSV: header line in the middle is skipped", async () => {
    const g = await gridOf("A, x, 1, 2\nStore, Product, a, b\nB, x, 0, 1\n");
    assert.deepEqual(g.stores, ["A", "B"]);
  });

  test("CSV: signed integers accepted", async () => {
    const g = await gridOf("A, x, +4, -2\n");
    assert.deepEqual([g.has[0], g.needs[0]], [4, -2]);
  });

  test("CSV: invalid input is rejected with its line number", async () => {
    await assert.rejects(() => parseCsv(bytes("A, x, 1.5, 2\n")), /^Line 1: stock "1.5" is not a valid integer$/);
    await assert.rejects(() => parseCsv(bytes("A, x, 1e3, 2\n")), /^Line 1: stock "1e3"/);
    await assert.rejects(() => parseCsv(bytes("H\nA, x, 1\n")), /^Line 1: expected at least 4 columns, got 1$/);
    await assert.rejects(() => parseCsv(bytes("")), /^No stock rows found/);
  });

  test("CSV: line numbers stay right when a big file is split across workers", async () => {
    const text = dstock.generator.generateCsv({ stores: 50, products: 3000, seed: 5 }) + "Z, q, oops, 1\n";
    const line = text.split("\n").length - 1;
    await assert.rejects(() => parseCsv(bytes(text)), new RegExp(`^Line ${line}: stock "oops"`));
  });

  /* ------------------------------------------------------------ optimiser */

  test("Example data: one transfer, +10% availability", async () => {
    const g = await gridOf(dstock.EXAMPLE_CSV);
    const r = await optimize(g, { minProducts: 1, maxTo: 4, ...NO_PRIORITY });
    assert.equal(r.osaIncrease.toFixed(2), "10.00");
    assert.equal(signature(r.transfers), signature([{ from: "Bucuresti", to: "Paris", total: 6, osa: 1,
      products: [{ product: "Apples", quant: 2 }, { product: "Corn", quant: 4 }] }]));
  });

  test("Same result as the reference algorithm: 120 random datasets x 1/3/8 threads", async () => {
    let cases = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const r = dstock.generator.rng(seed * 7919);
      const stores = 2 + Math.floor(r() * 12), products = 1 + Math.floor(r() * 40);
      const text = dstock.generator.generateCsv({ stores, products, seed, density: 0.5 + r() * 0.5, maxStock: 8, maxOptim: 8 });
      const g = await gridOf(text);
      const settings = {
        minProducts: 1 + Math.floor(r() * 6), maxTo: Math.floor(r() * 5), // maxTo 0 = default (10)
        secure: g.stores.filter(() => r() < 0.15), destock: g.stores.filter(() => r() < 0.15),
      };
      const expected = dstock.reference.optimize(dstock.reference.toMatrix(g), settings);
      for (const threads of [1, 3, 8]) {
        const got = await optimize(g, settings, { threads });
        assert.equal(signature(got.transfers), signature(expected.transfers), `seed ${seed}, ${threads} threads`);
        assert.ok(Math.abs(got.osaIncrease - expected.osaIncrease) < 1e-9, `OSA, seed ${seed}`);
        cases++;
      }
    }
    return `${cases} cases`;
  });

  test("Same result as the reference on a medium dataset (30 stores x 1,000 products)", async () => {
    const g = await gridOf(dstock.generator.generateCsv({ stores: 30, products: 1000, seed: 11 }));
    const settings = { minProducts: 20, maxTo: 4, ...NO_PRIORITY };
    let t = performance.now();
    const expected = dstock.reference.optimize(dstock.reference.toMatrix(g), settings);
    const refMs = performance.now() - t;
    t = performance.now();
    const got = await optimize(g, settings);
    const ms = performance.now() - t;
    assert.equal(signature(got.transfers), signature(expected.transfers));
    return `${got.transfers.length} transfers · reference ${refMs.toFixed(0)} ms, optimiser ${ms.toFixed(0)} ms`;
  });

  test("Result does not depend on the thread count", async () => {
    const g = await gridOf(dstock.generator.generateCsv({ stores: 40, products: 3000, seed: 3 }));
    const settings = { minProducts: 20, maxTo: 4, secure: ["Store007"], destock: ["Store012"] };
    const one = await optimize(g, settings, { threads: 1 });
    for (const threads of [2, 5, 16]) {
      assert.equal(signature((await optimize(g, settings, { threads })).transfers), signature(one.transfers), `${threads} threads`);
    }
  });

  test("Replaying the transfers rebuilds the same final stock", async () => {
    const g = await gridOf(dstock.generator.generateCsv({ stores: 15, products: 500, seed: 9 }));
    const r = await optimize(g, { minProducts: 5, maxTo: 3, ...NO_PRIORITY });
    assert.deepEqual([...replay(g, r.transfers)], [...r.hasAfter]);
  });

  test("Cancelling stops the run", async () => {
    const g = await gridOf(dstock.generator.generateCsv({ stores: 20, products: 500, seed: 2 }));
    let calls = 0;
    await assert.rejects(async () => {
      try { await optimize(g, { minProducts: 1, maxTo: 4, ...NO_PRIORITY }, { isCancelled: () => ++calls > 3 }); }
      catch (e) { if (e instanceof Cancelled) throw new Error("cancelled"); throw e; }
    }, /^cancelled$/);
  });

  /* ------------------------------------------------------------ fingerprint + CSV export */

  test("Fingerprint ignores row order and formatting, but not values", async () => {
    const a = await gridOf("Store,Product,Stock,Optim\nA,x,1,2\nB,y,3,4\n");
    const b = await gridOf('B, y, 3, 4, Fast\n"A", x, +1, 2\n');
    const c = await gridOf("A,x,1,2\nB,y,3,5\n");
    assert.equal(a.key, b.key, "same data");
    assert.ok(a.key !== c.key, "different data must give a different key");
  });

  test("Exported stock CSV loads back as the same data", async () => {
    const ds = await parseCsv(bytes(dstock.generator.generateCsv({ stores: 5, products: 200, seed: 4, density: 0.7 })));
    ds.push("Store, with \"quotes\"", "P,comma", 3, 1, "T");
    const exported = await dstock.csv.stockCsv(ds).arrayBuffer();
    assert.equal(buildGrid(await parseCsv(exported)).key, buildGrid(ds).key);
  });

  test("Transfers CSV has one line per product moved", async () => {
    const g = await gridOf(dstock.EXAMPLE_CSV);
    const r = await optimize(g, { minProducts: 1, maxTo: 4, ...NO_PRIORITY });
    const text = await dstock.csv.transfersCsv(r.transfers).text();
    assert.equal(text, "From, To, Product, Quantity\nBucuresti,Paris,Apples,2\nBucuresti,Paris,Corn,4\n");
  });

  test("Exports neutralise spreadsheet formulas in names", async () => {
    const f = dstock.csv.field;
    assert.equal(f('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
    assert.equal(f("+1+1"), "'+1+1");
    assert.equal(f("-2+3"), "'-2+3");
    assert.equal(f("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(f("\tcmd"), "'\tcmd");
    assert.equal(f("Paris"), "Paris");
    assert.equal(f("a,b"), '"a,b"');
  });

  /* ------------------------------------------------------------ history */

  test("History: save, list per input, reopen, delete", async () => {
    const DB = "dstock-test";
    await dstock.History.destroy(DB);
    const h = await dstock.History.open(DB);
    assert.ok(h, "IndexedDB available");
    try {
      const g = await gridOf(dstock.generator.generateCsv({ stores: 8, products: 300, seed: 6 }));
      const other = await gridOf(dstock.EXAMPLE_CSV);
      const settings = { minProducts: 5, maxTo: 2, secure: ["Store002"], destock: [] };
      const r = await optimize(g, settings);
      const id1 = await h.save({ grid: g, fileName: "a.csv", settings, result: r, durationMs: 12 });
      await new Promise(res => setTimeout(res, 5));
      const id2 = await h.save({ grid: g, fileName: "b.csv", settings, result: r, durationMs: 34 });
      await h.save({ grid: other, fileName: "example.csv", settings: { minProducts: 1, maxTo: 4, ...NO_PRIORITY },
        result: await optimize(other, { minProducts: 1, maxTo: 4, ...NO_PRIORITY }), durationMs: 1 });

      const runs = await h.list(g.key);
      assert.deepEqual(runs.map(x => x.id), [id2, id1], "only this input's runs, newest first");
      assert.deepEqual(runs[0].settings, settings);
      assert.equal(runs[0].stats.osaIncrease, r.osaIncrease);
      assert.equal(signature(await h.transfers(id1, g)), signature(r.transfers), "transfers come back intact");

      await h.remove(id1);
      assert.deepEqual((await h.list(g.key)).map(x => x.id), [id2]);
      await h.clear(g.key);
      assert.equal((await h.list(g.key)).length, 0);
      assert.equal((await h.list(other.key)).length, 1, "other input untouched");
    } finally {
      h.close();
      await dstock.History.destroy(DB);
    }
  });
})(window.dstock = window.dstock || {});

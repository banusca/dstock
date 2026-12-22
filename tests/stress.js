/*
 * Stress test page logic.
 *
 * URL parameters fill the form (stores, products, seed, minProducts, maxTo,
 * threads, reference=0|1). With auto=1 it starts immediately, and with
 * report=<url> the JSON result is POSTed there (for headless runs).
 */
(function (dstock) {
  "use strict";

  const form = document.getElementById("form");
  const log = msg => { document.getElementById("log").textContent += msg + "\n"; };
  const params = new URLSearchParams(location.search);

  form.threads.value = dstock.pool.CORES;
  for (const k of ["stores", "products", "seed", "minProducts", "maxTo", "threads"]) if (params.has(k)) form[k].value = params.get(k);
  if (params.has("reference")) form.reference.checked = params.get("reference") !== "0";

  const options = () => ({
    stores: +form.stores.value, products: +form.products.value, seed: +form.seed.value,
    minProducts: +form.minProducts.value, maxTo: +form.maxTo.value, threads: +form.threads.value,
    reference: form.reference.checked,
  });
  const generate = o => dstock.generator.generateCsv({ stores: o.stores, products: o.products, seed: o.seed });
  const signature = ts => JSON.stringify(ts.map(t => [t.from, t.to, t.products.map(p => p.product + ":" + p.quant).sort()]));
  const ms = v => (v < 1000 ? v.toFixed(0) + " ms" : (v / 1000).toFixed(2) + " s");
  const nextFrame = () => new Promise(r => setTimeout(r, 0));

  async function run(o) {
    document.getElementById("log").textContent = "";
    document.getElementById("report").innerHTML = "";
    const out = { options: o };
    let t = performance.now();
    log(`generating ${o.stores} stores × ${o.products} products (seed ${o.seed})…`); await nextFrame();
    const buffer = new TextEncoder().encode(generate(o)).buffer;
    out.generateMs = performance.now() - t;
    out.megabytes = buffer.byteLength / 1048576;

    log("parsing…"); await nextFrame();
    t = performance.now();
    const ds = await dstock.data.parseCsv(buffer);
    out.parseMs = performance.now() - t;
    t = performance.now();
    const grid = dstock.data.buildGrid(ds);
    out.gridMs = performance.now() - t;
    out.rows = ds.n;

    const settings = { minProducts: o.minProducts, maxTo: o.maxTo, secure: [], destock: [] };
    log("optimising…"); await nextFrame();
    t = performance.now();
    const result = await dstock.optimizer.optimize(grid, settings, { threads: o.threads });
    out.optimizeMs = performance.now() - t;
    out.threads = result.threads;
    out.transfers = result.transfers.length;
    out.lines = result.lines;
    out.osaIncrease = result.osaIncrease;

    if (o.reference) {
      log("running the reference algorithm (slow)…"); await nextFrame();
      t = performance.now();
      const ref = dstock.reference.optimize(dstock.reference.toMatrix(grid), settings);
      out.referenceMs = performance.now() - t;
      out.identical = signature(ref.transfers) === signature(result.transfers) && Math.abs(ref.osaIncrease - result.osaIncrease) < 1e-9;
    }
    log("done.");
    report(out);
    return out;
  }

  function report(o) {
    const rows = [
      ["Data", `${o.options.stores} stores × ${o.options.products} products · ${o.rows.toLocaleString()} rows · ${o.megabytes.toFixed(1)} MB`],
      ["Result", `${o.transfers} transfers · ${o.lines.toLocaleString()} product lines · availability +${o.osaIncrease.toFixed(4)}%`],
      ["Generate", ms(o.generateMs)],
      ["Parse CSV", ms(o.parseMs) + ` (+ ${ms(o.gridMs)} grid)`],
      [`Optimise (${o.threads} threads)`, ms(o.optimizeMs)],
    ];
    if (o.referenceMs !== undefined) {
      rows.push(["Reference algorithm", `${ms(o.referenceMs)} (×${(o.referenceMs / o.optimizeMs).toFixed(1)} slower)`]);
      rows.push(["Same result as reference", `<span class="${o.identical ? "pass" : "fail"}">${o.identical ? "yes, identical" : "NO, results differ"}</span>`]);
    }
    document.getElementById("report").innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
  }

  form.onsubmit = async e => {
    e.preventDefault();
    const btn = document.getElementById("runBtn");
    btn.disabled = true;
    try { await run(options()); } catch (err) { log("ERROR: " + err.message); } finally { btn.disabled = false; }
  };

  document.getElementById("downloadBtn").onclick = () => {
    const o = options();
    dstock.csv.download(`stress-${o.stores}x${o.products}-seed${o.seed}.csv`, new Blob([generate(o)], { type: "text/csv" }));
  };

  if (params.get("auto") === "1") {
    (async () => {
      let out;
      try { out = await run(options()); } catch (err) { out = { error: String(err && err.stack || err) }; log("ERROR: " + out.error); }
      const url = params.get("report");
      if (url) await fetch(url, { method: "POST", mode: "no-cors", body: JSON.stringify(out) });
    })();
  }
})(window.dstock = window.dstock || {});

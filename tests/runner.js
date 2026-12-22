/*
 * Minimal in-browser test runner.
 *
 *   test("name", async () => { assert.equal(a, b); });
 *
 * Results are shown on the page. For automation, open the page with
 * ?report=<url> and a JSON summary is POSTed there when the run ends.
 */
(function (dstock) {
  "use strict";

  const tests = [];
  const test = (name, fn) => tests.push({ name, fn });

  class AssertionError extends Error {}
  const show = v => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const assert = {
    ok(cond, msg = "expected true") { if (!cond) throw new AssertionError(msg); },
    equal(actual, expected, msg = "") {
      if (actual !== expected) throw new AssertionError(`${msg ? msg + ": " : ""}got ${show(actual)}, expected ${show(expected)}`);
    },
    deepEqual(actual, expected, msg = "") {
      const a = show(actual), e = show(expected);
      if (a !== e) throw new AssertionError(`${msg ? msg + ": " : ""}got ${a.slice(0, 300)}, expected ${e.slice(0, 300)}`);
    },
    async rejects(fn, pattern, msg = "") {
      try { await fn(); } catch (e) {
        if (pattern && !pattern.test(e.message)) throw new AssertionError(`${msg ? msg + ": " : ""}wrong error: ${e.message}`);
        return;
      }
      throw new AssertionError(`${msg ? msg + ": " : ""}expected an error`);
    },
  };

  async function run() {
    const out = document.getElementById("results"), summary = document.getElementById("summary");
    const results = [];
    const t0 = performance.now();
    for (const t of tests) {
      const row = document.createElement("div");
      row.className = "test running";
      row.textContent = "… " + t.name;
      out.appendChild(row);
      const start = performance.now();
      try {
        const note = await t.fn();
        const ms = performance.now() - start;
        results.push({ name: t.name, ok: true, ms, note });
        row.className = "test pass";
        row.textContent = `✓ ${t.name}  (${ms.toFixed(0)} ms)${note ? "  " + note : ""}`;
      } catch (e) {
        const ms = performance.now() - start;
        results.push({ name: t.name, ok: false, ms, error: String(e && e.message || e) });
        row.className = "test fail";
        row.textContent = `✗ ${t.name}: ${e && e.message || e}`;
        console.error(e);
      }
    }
    const failed = results.filter(r => !r.ok).length;
    summary.className = failed ? "fail" : "pass";
    summary.textContent = `${results.length - failed}/${results.length} passed in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    const report = new URLSearchParams(location.search).get("report");
    if (report) await fetch(report, { method: "POST", mode: "no-cors", body: JSON.stringify({ passed: results.length - failed, failed, results }) });
    return results;
  }

  dstock.testing = { test, assert, run };
})(window.dstock = window.dstock || {});

// Runs the browser test pages in headless Chrome and exits non-zero on failure.
//
//   node tests/ci.mjs
//
// No npm packages needed: it starts Chrome/Chromium (set CHROME to its path if it
// is not found), opens the pages from disk with ?report=<local url>, and waits for
// the JSON result each page POSTs back when it finishes.

import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const checks = [
  {
    name: "unit and equivalence tests",
    page: "tests/index.html",
    query: {},
    verdict: r => ({
      ok: r.failed === 0,
      text: `${r.passed} passed, ${r.failed} failed` +
        r.results.filter(t => !t.ok).map(t => `\n    ✗ ${t.name}: ${t.error}`).join(""),
    }),
  },
  {
    name: "stress test vs reference algorithm (20 stores x 2,000 products)",
    page: "tests/stress.html",
    query: { auto: 1, stores: 20, products: 2000, reference: 1 },
    verdict: r => ({
      ok: !r.error && r.identical === true,
      text: r.error ? r.error : `${r.transfers} transfers, identical to reference: ${r.identical}, ` +
        `optimiser ${Math.round(r.optimizeMs)} ms vs reference ${Math.round(r.referenceMs)} ms`,
    }),
  },
];

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const files = {
    win32: [
      `${process.env["ProgramFiles"]}\\Google\\Chrome\\Application\\chrome.exe`,
      `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
    ],
    darwin: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ],
  }[process.platform] || [];
  for (const f of files) if (existsSync(f)) return f;
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    if (spawnSync("which", [name]).status === 0) return name;
  }
  throw new Error("Chrome/Chromium not found: set CHROME to its path");
}

function runPage(chrome, { page, query }, timeoutMs = 5 * 60 * 1000) {
  return new Promise((resolvePage, rejectPage) => {
    let browser = null, profile = null, timer = null, finished = false;
    const finish = (err, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (browser) browser.kill();
      server.close();
      setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} }, 500);
      err ? rejectPage(err) : resolvePage(result);
    };

    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
        res.end();
        try { finish(null, JSON.parse(body)); } catch (e) { finish(new Error(`bad report from ${page}: ${body.slice(0, 200)}`)); }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const report = `http://127.0.0.1:${server.address().port}/`;
      const url = pathToFileURL(join(root, page)).href + "?" + new URLSearchParams({ ...query, report });
      profile = mkdtempSync(join(tmpdir(), "dstock-ci-"));
      browser = spawn(chrome, [
        "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", `--user-data-dir=${profile}`, url,
      ], { stdio: "ignore" });
      browser.on("error", err => finish(err));
      timer = setTimeout(() => finish(new Error(`${page} did not report within ${timeoutMs / 1000} s`)), timeoutMs);
    });
  });
}

const chrome = findChrome();
console.log(`browser: ${chrome}`);
let failed = 0;
for (const check of checks) {
  const start = Date.now();
  try {
    const { ok, text } = check.verdict(await runPage(chrome, check));
    console.log(`${ok ? "PASS" : "FAIL"}  ${check.name} (${((Date.now() - start) / 1000).toFixed(1)} s)\n    ${text}`);
    if (!ok) failed++;
  } catch (err) {
    console.log(`FAIL  ${check.name}\n    ${err.message}`);
    failed++;
  }
}
process.exit(failed ? 1 : 0);

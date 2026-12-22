/*
 * Worker pool.
 *
 * Workers are created from a Blob URL so the app also runs when index.html is
 * opened straight from disk (file://). If a browser refuses workers, the same
 * code runs on the main thread instead (slower, but correct).
 */
(function (dstock) {
  "use strict";

  const CORES = navigator.hardwareConcurrency || 4;
  let url = null;
  let blocked = false; // set once workers have failed; then everything runs inline

  function workerUrl() {
    return url || (url = URL.createObjectURL(new Blob([`(${dstock.workerMain})(self);`], { type: "text/javascript" })));
  }

  function create(inline) {
    let w;
    if (inline) {
      const scope = { postMessage: d => setTimeout(() => w.onmessage({ data: d })) };
      dstock.workerMain(scope);
      w = { postMessage: d => setTimeout(() => scope.onmessage({ data: d })), terminate() {}, inline: true };
    } else {
      w = new Worker(workerUrl());
    }
    let pending = null;
    w.onmessage = e => { const p = pending; pending = null; p.resolve(e.data); };
    w.onerror = e => { const p = pending; pending = null; if (p) p.reject(new Error(e.message || "Worker failed")); };
    /** Send one message and wait for its reply. One call at a time per worker. */
    w.call = (msg, transfer) => new Promise((resolve, reject) => {
      pending = { resolve, reject };
      w.postMessage(msg, transfer || []);
    });
    return w;
  }

  /**
   * Run fn(workers) with `count` workers and terminate them afterwards.
   * Falls back to a single inline worker if the browser blocks workers.
   */
  async function withWorkers(count, fn) {
    let pool = [];
    try {
      if (!blocked) {
        try {
          pool = Array.from({ length: Math.max(1, count) }, () => create(false));
          await Promise.all(pool.map(w => w.call({ cmd: "init", N: 0, L: 0, P0: 0, has: null, sur: null })));
        } catch (e) {
          pool.forEach(w => w.terminate());
          blocked = true;
        }
      }
      if (blocked) pool = [create(true)];
      return await fn(pool);
    } finally {
      pool.forEach(w => w.terminate());
    }
  }

  dstock.pool = { CORES, withWorkers };
})(window.dstock = window.dstock || {});

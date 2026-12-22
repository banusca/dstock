/*
 * The app: state, actions and event wiring.
 */
(function (dstock) {
  "use strict";

  const { $, fmtInt, fmtDuration, fmtDate, show, debounce } = dstock.dom;
  const { Dataset, parseCsv, buildGrid } = dstock.data;
  const { optimize, summarize, replay, Cancelled } = dstock.optimizer;
  const views = dstock.views;

  const state = {
    ds: null,            // Dataset: the rows as loaded/edited
    grid: null,          // dense grid built from ds (rebuilt after edits)
    source: "",          // file name
    secure: new Set(), destock: new Set(),
    result: null,        // result shown (fresh run or reopened from history)
    resultRunId: null,   // history id of the shown result
    view: "cards",
    running: false, cancel: false,
    history: null,       // dstock.History, or null if unavailable
    runs: [],            // history runs for the current grid
  };

  /* ------------------------------------------------------------ rendering */

  const dataHandlers = { onEdit: editCell, onDelete: deleteRow };
  const historyActions = { open: openRun, settings: useRunSettings, export: exportRun, delete: deleteRun };

  function render({ data = true } = {}) {
    $("run").disabled = !state.grid || state.running;
    views.stockInfo(state);
    views.chips(state, toggleStore);
    views.kpis(state);
    views.transfers(state);
    views.matrix(state);
    views.history(state, historyActions);
    if (data) views.data(state, dataHandlers);
    else $("cRows").textContent = state.ds ? fmtInt(state.ds.n) : 0;
  }

  function status(text) { $("runStatus").textContent = text; }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll("[data-pane]").forEach(p => show(p, p.dataset.pane === name));
  }

  /* ------------------------------------------------------------ data */

  async function setDataset(ds, source) {
    state.ds = ds;
    if (source) state.source = source;
    await dataChanged();
    for (const set of [state.secure, state.destock]) for (const s of [...set]) if (!state.grid.stores.includes(s)) set.delete(s);
    show("parseError", false);
    render();
  }

  /** Rebuild the grid and drop any result; the history list follows the new fingerprint. */
  async function dataChanged() {
    state.grid = state.ds ? buildGrid(state.ds) : null;
    state.result = null;
    state.resultRunId = null;
    await refreshRuns();
  }

  async function refreshRuns() {
    state.runs = state.history && state.grid ? await state.history.list(state.grid.key) : [];
  }

  async function loadBuffer(buffer, name) {
    $("stockInfo").textContent = `Parsing ${name} (${(buffer.byteLength / 1048576).toFixed(1)} MB)…`;
    const t0 = performance.now();
    try {
      const ds = await parseCsv(buffer);
      await setDataset(ds, name);
      status(buffer.byteLength > 1 << 20 ? `Loaded ${fmtInt(ds.n)} rows in ${fmtDuration(performance.now() - t0)}.` : "");
      if (state.runs.length) status(`${$("runStatus").textContent} ${state.runs.length} earlier run(s) of this data in History.`.trim());
    } catch (e) {
      $("stockInfo").textContent = "";
      $("parseError").textContent = e.message;
      show("parseError", true);
    }
  }

  function readFile(file) {
    if (!file) return;
    $("stockInfo").textContent = `Reading ${file.name}…`;
    file.arrayBuffer().then(b => loadBuffer(b, file.name));
  }

  async function editCell(i, key, value) {
    const ds = state.ds;
    if (key === "has" || key === "needs") ds[key][i] = parseInt(value, 10) || 0;
    else ds[key][i] = ds.id(key + "s", value.trim());
    await dataChanged();
    render({ data: false });
  }

  async function deleteRow(i) {
    state.ds.remove(i);
    await setDataset(state.ds);
  }

  async function addRow() {
    if (!state.ds) state.ds = new Dataset();
    const ds = state.ds;
    ds.push(ds.n ? ds.name("stores", ds.store[ds.n - 1]) : "", "", 0, 0, "");
    $("dStore").value = ""; $("dProduct").value = "";
    await dataChanged();
    render();
    const box = $("dataOut");
    box.scrollTop = box.scrollHeight;
    const input = box.querySelector(`tr[data-i="${ds.n - 1}"] input[data-k="product"]`);
    if (input) input.focus();
  }

  function toggleStore(kind, store) {
    const [set, other] = kind === "secure" ? [state.secure, state.destock] : [state.destock, state.secure];
    if (set.has(store)) set.delete(store); else { set.add(store); other.delete(store); }
    views.chips(state, toggleStore);
  }

  /* ------------------------------------------------------------ optimisation */

  function readSettings() {
    return {
      minProducts: parseInt($("minProducts").value, 10) || 0,
      maxTo: parseInt($("maxTo").value, 10) || 0,
      secure: [...state.secure],
      destock: [...state.destock],
    };
  }

  async function run() {
    const settings = readSettings(), grid = state.grid;
    state.running = true; state.cancel = false; state.result = null; state.resultRunId = null;
    $("run").disabled = true;
    status("");
    show("progressBox", true);
    $("progressBar").style.width = "0";
    $("progressText").textContent = "Starting…";

    let lastPaint = 0;
    const onProgress = (phase, fraction, found) => {
      const now = performance.now();
      if (now - lastPaint < 80) return;
      lastPaint = now;
      $("progressBar").style.width = (fraction * 100).toFixed(1) + "%";
      $("progressText").textContent = phase === "score"
        ? `Scoring store pairs… ${(fraction * 100).toFixed(0)}%`
        : `Optimising… ${fmtInt(found)} transfers so far`;
    };

    const t0 = performance.now();
    try {
      const result = await optimize(grid, settings, {
        threads: parseInt($("threads").value, 10) || 1, onProgress, isCancelled: () => state.cancel,
      });
      const durationMs = performance.now() - t0;
      state.result = result;
      const on = result.threads ? `${result.threads} thread${result.threads > 1 ? "s" : ""}` : "the main thread (workers unavailable)";
      status(`Done in ${fmtDuration(durationMs)} on ${on}.`);
      if (state.history) {
        try {
          state.resultRunId = await state.history.save({ grid, fileName: state.source, settings, result, durationMs });
          await refreshRuns();
          status(`${$("runStatus").textContent} Saved to History.`);
        } catch (e) {
          status(`${$("runStatus").textContent} Could not save to History: ${e.message}`);
        }
      }
    } catch (e) {
      status(e instanceof Cancelled ? "Cancelled." : "Error: " + e.message);
    } finally {
      state.running = false;
      show("progressBox", false);
      render({ data: false });
      switchTab("transfers");
    }
  }

  /* ------------------------------------------------------------ history */

  async function openRun(id) {
    const run = await state.history.get(id);
    const transfers = await state.history.transfers(id, state.grid);
    if (!run || !transfers) return;
    state.result = summarize(state.grid, replay(state.grid, transfers), transfers, run.stats.threads);
    state.resultRunId = id;
    status(`Showing the run from ${fmtDate(run.createdAt)} (${views.settingsText(run.settings)}).`);
    render({ data: false });
    switchTab("transfers");
  }

  async function useRunSettings(id) {
    const run = await state.history.get(id);
    $("minProducts").value = run.settings.minProducts;
    $("maxTo").value = run.settings.maxTo;
    state.secure = new Set(run.settings.secure.filter(s => state.grid.stores.includes(s)));
    state.destock = new Set(run.settings.destock.filter(s => state.grid.stores.includes(s)));
    views.chips(state, toggleStore);
    status(`Settings copied from the run of ${fmtDate(run.createdAt)}.`);
  }

  async function exportRun(id) {
    const run = await state.history.get(id);
    const transfers = await state.history.transfers(id, state.grid);
    dstock.csv.download(`opti-${dstock.csv.timestamp(new Date(run.createdAt))}.csv`, dstock.csv.transfersCsv(transfers));
  }

  async function deleteRun(id) {
    await state.history.remove(id);
    if (state.resultRunId === id) state.resultRunId = null;
    await refreshRuns();
    views.history(state, historyActions);
  }

  async function clearHistory() {
    if (!state.grid || !confirm(`Delete all ${state.runs.length} saved runs of this data?`)) return;
    await state.history.clear(state.grid.key);
    state.resultRunId = null;
    await refreshRuns();
    views.history(state, historyActions);
  }

  /* ------------------------------------------------------------ wiring */

  function wire() {
    const drop = $("drop"), file = $("file");
    drop.onclick = () => file.click();
    drop.onkeydown = e => { if (e.key === "Enter" || e.key === " ") file.click(); };
    file.onchange = () => { readFile(file.files[0]); file.value = ""; };
    ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => readFile(e.dataTransfer.files[0]));

    $("loadExample").onclick = () => {
      $("minProducts").value = 1;
      loadBuffer(new TextEncoder().encode(dstock.EXAMPLE_CSV).buffer, "example.csv");
    };

    $("threads").value = dstock.pool.CORES;
    $("threadsHint").textContent = `Parallel workers. This machine has ${dstock.pool.CORES} logical cores.`;

    $("run").onclick = run;
    $("cancel").onclick = () => { state.cancel = true; };

    document.querySelectorAll(".tab").forEach(t => (t.onclick = () => switchTab(t.dataset.tab)));
    document.querySelectorAll(".view-btn").forEach(b => (b.onclick = () => {
      state.view = b.dataset.view;
      document.querySelectorAll(".view-btn").forEach(x => x.classList.toggle("active", x === b));
      views.transfers(state);
    }));

    ["mStore", "mProduct"].forEach(id => ($(id).oninput = debounce(() => views.matrix(state))));
    ["dStore", "dProduct"].forEach(id => ($(id).oninput = debounce(() => views.data(state, dataHandlers))));

    $("exportCsv").onclick = () => {
      if (state.result) dstock.csv.download(`opti-${dstock.csv.timestamp()}.csv`, dstock.csv.transfersCsv(state.result.transfers));
    };
    $("exportStock").onclick = () => {
      if (state.ds) dstock.csv.download("stock.csv", dstock.csv.stockCsv(state.ds));
    };
    $("addRow").onclick = addRow;
    $("clearHistory").onclick = clearHistory;
  }

  async function start() {
    wire();
    state.history = await dstock.History.open();
    render();
  }

  dstock.app = { start, state };
})(window.dstock = window.dstock || {});

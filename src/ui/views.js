/*
 * Rendering. Each function draws one part of the page from the app state.
 * Large data is capped on screen; exports always contain everything.
 */
(function (dstock) {
  "use strict";

  const { $, esc, fmtInt, fmtPct, fmtSigned, fmtDuration, fmtDate, show } = dstock.dom;
  const LIMITS = { dataRows: 1000, cards: 300, tableRows: 3000, matrixStores: 200, matrixProducts: 60, pills: 40 };

  function stockInfo(state) {
    const g = state.grid;
    $("stockInfo").textContent = g ? `${state.source || "stock"} · ${fmtInt(g.N)} stores, ${fmtInt(g.P)} products` : "";
  }

  function chips(state, onToggle) {
    const stores = state.grid ? state.grid.stores : [];
    for (const [id, set, cls] of [["secureChips", state.secure, "secure"], ["destockChips", state.destock, "destock"]]) {
      const box = $(id);
      if (!stores.length) { box.innerHTML = '<span class="empty-note">Load stock to choose stores</span>'; continue; }
      box.innerHTML = stores.map(s => `<span class="chip ${cls} ${set.has(s) ? "on" : ""}" data-store="${esc(s)}">${esc(s)}</span>`).join("");
      box.querySelectorAll(".chip").forEach(ch => (ch.onclick = () => onToggle(cls, ch.dataset.store)));
    }
  }

  function kpis(state) {
    const r = state.result, box = $("kpis");
    show(box, !!r);
    if (!r) return;
    box.innerHTML = [
      ["OSA increase", fmtSigned(r.osaIncrease), r.osaIncrease > 0 ? "good" : ""],
      ["OSA before → after", `${fmtPct(r.osaBefore)} → ${fmtPct(r.osaAfter)}`, ""],
      ["Transfers", fmtInt(r.transfers.length), ""],
      ["Units moved", fmtInt(r.units), ""],
    ].map(([l, v, c]) => `<div class="kpi"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`).join("");
  }

  function transfers(state) {
    const r = state.result;
    $("cTransfers").textContent = r ? fmtInt(r.transfers.length) : 0;
    show("transfersEmpty", !r || r.transfers.length === 0);
    show("transfersOut", !!r && r.transfers.length > 0);
    $("transfersEmpty").querySelector("div").textContent = r
      ? "No transfer meets the current settings. Try lowering “Minimum units per transfer”."
      : "Load stock and run an optimisation to see the proposed transfers.";
    if (!r) return;

    show("transferCards", state.view === "cards");
    show("transferTable", state.view === "table");
    if (state.view === "cards") {
      $("transferCards").innerHTML = r.transfers.slice(0, LIMITS.cards).map((t, i) => `
        <div class="transfer">
          <div class="transfer-head">
            <div class="route"><span class="badge">#${i + 1}</span> ${esc(t.from)}<span class="arrow">→</span>${esc(t.to)}</div>
            <div class="row">
              ${t.osa ? `<span class="badge good">+${fmtInt(t.osa)} back in stock</span>` : ""}
              <span class="badge">${fmtInt(t.total)} units · ${fmtInt(t.products.length)} products</span>
            </div>
          </div>
          <div class="pill-list">${t.products.slice(0, LIMITS.pills).map(p => `<span class="pill">${esc(p.product)} <b>×${p.quant}</b></span>`).join("")}${
            t.products.length > LIMITS.pills ? `<span class="pill">+${fmtInt(t.products.length - LIMITS.pills)} more</span>` : ""}</div>
        </div>`).join("") + (r.transfers.length > LIMITS.cards
          ? `<div class="note">Showing the first ${LIMITS.cards} of ${fmtInt(r.transfers.length)} transfers. Export the CSV to see them all.</div>` : "");
    } else {
      let html = "", n = 0;
      outer: for (let i = 0; i < r.transfers.length; i++) {
        const t = r.transfers[i];
        for (const p of t.products) {
          if (n++ >= LIMITS.tableRows) break outer;
          html += `<tr><td>${i + 1}</td><td>${esc(t.from)}</td><td>${esc(t.to)}</td><td>${esc(p.product)}</td><td class="num">${p.quant}</td></tr>`;
        }
      }
      $("transferTable").innerHTML = `<table><thead><tr><th>#</th><th>From</th><th>To</th><th>Product</th><th class="num">Quantity</th></tr></thead><tbody>${html}</tbody></table>` +
        (r.lines > LIMITS.tableRows ? `<div class="note">Showing the first ${fmtInt(LIMITS.tableRows)} of ${fmtInt(r.lines)} lines. Export the CSV to see them all.</div>` : "");
    }
  }

  function cellClass(has, needs) {
    if (has <= 0) return "out";
    if (has < needs) return "low";
    if (has === needs) return "ok";
    return "over";
  }

  /** Indices of names containing the query (case-insensitive), at most `limit`. */
  function matching(names, query, limit) {
    const q = query.trim().toLowerCase(), out = [];
    for (let i = 0; i < names.length && out.length < limit; i++) if (!q || names[i].toLowerCase().includes(q)) out.push(i);
    return out;
  }

  function matrix(state) {
    const box = $("matrixOut"), g = state.grid;
    if (!g) { box.innerHTML = '<div class="placeholder">No stock loaded.</div>'; return; }
    const after = state.result ? state.result.hasAfter : g.has;
    const sIdx = matching(g.stores, $("mStore").value, LIMITS.matrixStores);
    const pIdx = matching(g.products, $("mProduct").value, LIMITS.matrixProducts);
    let html = `<table><thead><tr><th>Store</th>${pIdx.map(p => `<th>${esc(g.products[p])}</th>`).join("")}</tr></thead><tbody>`;
    for (const s of sIdx) {
      html += `<tr><td><b>${esc(g.stores[s])}</b></td>`;
      for (const p of pIdx) {
        const i = s * g.P + p;
        if (!g.present[i]) { html += "<td></td>"; continue; }
        const b = g.has[i], a = after[i];
        html += `<td><span class="cell ${cellClass(a, g.needs[i])}">${a !== b ? `<span class="was">${b}</span>` : ""}${a} / ${g.needs[i]}</span></td>`;
      }
      html += "</tr>";
    }
    html += "</tbody></table>";
    if (g.N > sIdx.length || g.P > pIdx.length) {
      html += `<div class="note">Showing ${sIdx.length} of ${fmtInt(g.N)} stores and ${pIdx.length} of ${fmtInt(g.P)} products. Use the filters to find others.</div>`;
    }
    box.innerHTML = html;
  }

  function data(state, { onEdit, onDelete }) {
    const ds = state.ds, box = $("dataOut");
    $("cRows").textContent = ds ? fmtInt(ds.n) : 0;
    if (!ds) { box.innerHTML = '<div class="placeholder">No stock loaded.</div>'; return; }
    const sq = $("dStore").value.trim().toLowerCase(), pq = $("dProduct").value.trim().toLowerCase();
    const okS = ds.dicts.stores.names.map(v => !sq || v.toLowerCase().includes(sq));
    const okP = ds.dicts.products.names.map(v => !pq || v.toLowerCase().includes(pq));
    const rows = [];
    let matches = 0;
    for (let i = 0; i < ds.n; i++) {
      if (okS[ds.store[i]] && okP[ds.product[i]]) { if (rows.length < LIMITS.dataRows) rows.push(i); matches++; }
    }
    box.innerHTML = `<table><thead><tr><th>Store</th><th>Product</th><th class="num">Stock</th><th class="num">Optim</th><th>Type</th><th></th></tr></thead><tbody>${
      rows.map(i => `<tr data-i="${i}">
        <td><input type="text" data-k="store" value="${esc(ds.name("stores", ds.store[i]))}"></td>
        <td><input type="text" data-k="product" value="${esc(ds.name("products", ds.product[i]))}"></td>
        <td class="num"><input type="number" data-k="has" value="${ds.has[i]}"></td>
        <td class="num"><input type="number" data-k="needs" value="${ds.needs[i]}"></td>
        <td><input type="text" data-k="type" value="${esc(ds.name("types", ds.type[i]))}"></td>
        <td><button class="small" data-del title="Delete row">✕</button></td>
      </tr>`).join("")
    }</tbody></table>` + (matches > rows.length
      ? `<div class="note">Showing the first ${fmtInt(rows.length)} of ${fmtInt(matches)} matching rows. All rows are used by the optimisation.</div>` : "");
    box.querySelectorAll("input").forEach(inp => (inp.onchange = () => onEdit(+inp.closest("tr").dataset.i, inp.dataset.k, inp.value)));
    box.querySelectorAll("[data-del]").forEach(btn => (btn.onclick = () => onDelete(+btn.closest("tr").dataset.i)));
  }

  function settingsText(s) {
    const parts = [`min ${s.minProducts} units`, `max ${s.maxTo} destinations`];
    if (s.secure.length) parts.push(`secure: ${s.secure.join(", ")}`);
    if (s.destock.length) parts.push(`de-stock: ${s.destock.join(", ")}`);
    return parts.join(" · ");
  }

  function history(state, actions) {
    const box = $("historyOut");
    $("cHistory").textContent = state.runs.length;
    show("clearHistory", state.runs.length > 0);
    if (!state.history) {
      box.innerHTML = '<div class="placeholder">History is not available in this browser (no IndexedDB).</div>';
      return;
    }
    if (!state.grid) { box.innerHTML = '<div class="placeholder">Load stock to see its earlier optimisations.</div>'; return; }
    if (!state.runs.length) { box.innerHTML = '<div class="placeholder">No optimisations of this data yet. Each run is saved here automatically.</div>'; return; }

    // Records come from browser storage shared by the whole origin: force every number to a number.
    const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const best = Math.max(...state.runs.map(r => num(r.stats.osaIncrease)));
    box.innerHTML = `<table class="hist-table"><thead><tr>
        <th>When</th><th>File</th><th>Settings</th><th class="num">Transfers</th><th class="num">Units</th><th class="num">OSA</th><th class="num">Time</th><th></th>
      </tr></thead><tbody>${state.runs.map(r => `
      <tr data-id="${num(r.id)}" class="${r.id === state.resultRunId ? "current" : ""}">
        <td>${esc(fmtDate(r.createdAt))}</td>
        <td class="muted">${esc(r.fileName || "")}</td>
        <td>${esc(settingsText(r.settings))}</td>
        <td class="num">${fmtInt(num(r.stats.transfers))}</td>
        <td class="num">${fmtInt(num(r.stats.units))}</td>
        <td class="num ${num(r.stats.osaIncrease) === best && best > 0 ? "best" : ""}">${fmtSigned(num(r.stats.osaIncrease))}</td>
        <td class="num muted">${fmtDuration(num(r.stats.durationMs))}</td>
        <td><div class="hist-actions">
          <button class="small" data-act="open" title="Show this result">Open</button>
          <button class="small" data-act="settings" title="Copy these settings to the form">Use settings</button>
          <button class="small" data-act="export" title="Download the transfers CSV">⬇</button>
          <button class="small" data-act="delete" title="Delete this run">✕</button>
        </div></td>
      </tr>`).join("")}</tbody></table>
      <div class="note">${state.runs.length} run${state.runs.length > 1 ? "s" : ""} of this exact stock data, newest first. The best OSA increase is in green.</div>`;
    box.querySelectorAll("[data-act]").forEach(btn => (btn.onclick = () => actions[btn.dataset.act](+btn.closest("tr").dataset.id)));
  }

  dstock.views = { stockInfo, chips, kpis, transfers, matrix, data, history, settingsText };
})(window.dstock = window.dstock || {});

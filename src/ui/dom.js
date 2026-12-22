/* Small DOM and formatting helpers. */
(function (dstock) {
  "use strict";

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtInt = n => n.toLocaleString();
  const fmtPct = (v, digits = 1) => v.toFixed(digits) + "%";
  const fmtSigned = (v, digits = 2) => (v >= 0 ? "+" : "") + v.toFixed(digits) + "%";
  const fmtDuration = ms => (ms < 10 ? "<0.01 s" : ms < 60000 ? (ms / 1000).toFixed(2) + " s" : Math.floor(ms / 60000) + " min " + Math.round((ms % 60000) / 1000) + " s");
  const fmtDate = t => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const show = (el, on) => (typeof el === "string" ? $(el) : el).classList.toggle("hidden", !on);
  const debounce = (fn, ms = 200) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };

  dstock.dom = { $, esc, fmtInt, fmtPct, fmtSigned, fmtDuration, fmtDate, show, debounce };
})(window.dstock = window.dstock || {});

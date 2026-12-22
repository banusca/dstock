/*
 * CSV output. Files are built in chunks, so millions of lines never become
 * one giant string.
 */
(function (dstock) {
  "use strict";

  const TRANSFERS_HEADER = "From, To, Product, Quantity";
  const STOCK_HEADER = "Store, Product, Stock, Optim, Type";

  /**
   * One CSV text field. Text starting with = + - @ (or a tab/CR) is prefixed with
   * an apostrophe, so a crafted store/product name cannot run as a formula when
   * the export is opened in a spreadsheet (CSV/formula injection).
   */
  function field(v) {
    v = String(v);
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }

  function buildBlob(header, each) {
    const parts = [header + "\n"];
    let buf = [];
    each(line => {
      buf.push(line);
      if (buf.length === 50000) { parts.push(buf.join("\n") + "\n"); buf = []; }
    });
    if (buf.length) parts.push(buf.join("\n") + "\n");
    return new Blob(parts, { type: "text/csv" });
  }

  function transfersCsv(transfers) {
    return buildBlob(TRANSFERS_HEADER, emit => {
      for (const t of transfers) {
        const from = field(t.from), to = field(t.to);
        for (const p of t.products) emit(`${from},${to},${field(p.product)},${p.quant}`);
      }
    });
  }

  function stockCsv(ds) {
    const S = ds.dicts.stores.names.map(field), Pn = ds.dicts.products.names.map(field), Ty = ds.dicts.types.names.map(field);
    return buildBlob(STOCK_HEADER, emit => {
      for (let i = 0; i < ds.n; i++) emit(`${S[ds.store[i]]},${Pn[ds.product[i]]},${ds.has[i]},${ds.needs[i]},${Ty[ds.type[i]]}`);
    });
  }

  function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function timestamp(date = new Date()) {
    return date.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  }

  dstock.csv = { field, transfersCsv, stockCsv, download, timestamp };
})(window.dstock = window.dstock || {});

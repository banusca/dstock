# dstock
Stock optimisation in the browser: proposes transfers between stores so that more products are in stock where they are needed.
It runs offline, needs no install or server, and uses every CPU core.

## Use
Open `index.html` in Chrome, Edge or Firefox (double-click it).

1. **Stock:** drop a CSV, or click *Load example data*.
2. **Settings:**
   - **Minimum units per transfer**
   - **Max destinations per store**
   - **Secure stock in:** priority receivers.
   - **De-stock:** priority senders.
   - **Threads**
3. **Run optimisation**, then export the transfers as CSV.

The tabs show:
- the **transfers**
- the **stock matrix** before and after (with store and product filters)
- the **input data**, which you can edit
- the **history** of runs

### Input CSV
```
Store, Product, Stock, Optim, Type
Paris, Apples, 7, 9, Fast
```
- `Stock` is the current quantity and `Optim` the target. Both are integers.
- `Type` is optional and not used by the optimiser.
- A header line is skipped wherever it appears, fields are trimmed, and quoted fields are supported.
- If a store/product pair appears more than once, the last row wins.

See [csv/example.csv](csv/example.csv).

### Output CSV
```
From, To, Product, Quantity
Bucuresti,Paris,Apples,2
```

### History
Every run is saved in the browser (IndexedDB) with its settings, results and transfers.
- Runs are grouped by a fingerprint of the stock data. Loading the same data again shows its earlier runs, even if the file has another name or its rows are in a different order.
- From the History tab you can reopen a run, copy its settings back into the form, export its transfers, or delete it.
- History stays in this browser profile and is never uploaded.

## How it works
Transfers are chosen greedily, one at a time:
1. For each pair of stores a → b, a can send `min(a's surplus, b's shortfall)` of every product.
   The pair's score is `0.99 × (products b has none of) + 0.01 × units`.
2. Pairs that aren't allowed are skipped:
   - a has used its destinations, or already sent to b;
   - the transfer moves fewer than the minimum units;
   - while priority stores are set, the pair involves neither a de-stock store as sender nor a secure-stock store as receiver.
3. The best score wins. Ties go to the alphabetically first `a-b`.
4. The transfer is applied and the process repeats. It stops when nothing qualifies, or after stores × max destinations transfers. Priority mode ends once no priority transfer is left.

A direct implementation re-scores every pair over every product after each transfer. This one does far less work and gets the identical result:
- **Only two stores change.** A pair's score depends only on its two stores, and a transfer a → b changes only a and b. So only the pairs that involve a or b are updated.
- **Only the moved products change.** A score is a sum over products, so each affected score is updated by (new − old) for the moved products only.
- **Work is split across cores.** Products are divided between Web Workers, and their partial sums are added together. CSV parsing is split across workers too.

## Project layout
```
index.html               app page
css/app.css              styles
src/core/worker.js       code run inside Web Workers: CSV chunk parsing, pair scoring
src/core/pool.js         worker pool (Blob URL workers, main-thread fallback)
src/core/dataset.js      Dataset (typed-array columns), parallel CSV parser, grid, fingerprint
src/core/optimizer.js    the optimiser
src/core/csv.js          CSV export
src/storage/history.js   run history (IndexedDB)
src/ui/                  dom helpers, views (rendering), app (state, actions, wiring)
tests/index.html         unit and equivalence tests
tests/stress.html        stress test and data generator
tests/reference.js       direct port of the original algorithm, used as the test reference
```
The scripts are plain scripts sharing a `dstock` namespace, not ES modules, because browsers block modules on pages opened from disk.

## Tests
Open `tests/index.html` to run the test suite in the browser, offline. It covers:
- **CSV parsing:** edge cases and error line numbers.
- **Reference comparison:** the same transfers as the reference algorithm on 360 random cases (120 datasets × 1, 3 and 8 threads) and on a medium dataset.
- **Threads:** the result doesn't depend on the thread count.
- **Fingerprint and export:** the fingerprint behaves as described, and exported CSVs load back as the same data.
- **History:** saving, listing, reopening and deleting runs.

Open `tests/stress.html` to generate seeded random data of any size, time each phase and compare the result with the reference.
It can also download the generated CSV. Generated files are not kept in the repo.

To run both pages headlessly from the command line, use `node tests/ci.mjs`. It needs Chrome or Chromium (set `CHROME` if it isn't found) but no npm packages, and it exits non-zero if anything fails.
It works through each page's `?report=<url>` option, which POSTs the results as JSON. `stress.html` also accepts `auto=1` and size parameters, for example `?auto=1&stores=20&products=5000&reference=0`.

## Security
- **Data stays in the browser.** Files are processed locally and history is kept in the browser's own storage (IndexedDB). The page loads nothing from other sites.
- **A strict Content-Security-Policy** in `index.html` allows only the app's own scripts and styles, and forbids network requests. Even if a crafted file managed to inject code, it could not send data anywhere.
- **Names from the CSV are always escaped** before they are shown on the page.
- **Exports neutralise spreadsheet formulas:** a name starting with `=`, `+`, `-` or `@` is written with a leading `'`.
- **The CI workflow** pins each GitHub Action to a commit, runs with read-only permissions except for the deploy step, and is kept up to date by Dependabot.

## Deployment
[.github/workflows/pages.yml](.github/workflows/pages.yml) runs `tests/ci.mjs` on every push and pull request.
When the tests pass on `main`, it publishes the app (`index.html`, `css/`, `src/`, `csv/`) to GitHub Pages at `https://<user>.github.io/dstock/`.

One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**.
On GitHub's free plan, a Pages site is public even when the repository is private. Stock data is never uploaded: files are processed in the visitor's browser.

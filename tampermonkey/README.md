# Brokerage Script Loader (Tampermonkey)

One userscript that holds the brochure/PDF extractors for several brokerage
websites. It adds a floating **Scripts ▾** button to brokerage pages; choose a
brokerage from the dropdown and its script runs straight away in the page's
console context, the same as pasting it into DevTools.

## Install

1. Install the [Tampermonkey](https://www.tampermonkey.net/) browser extension.
2. Tampermonkey icon → **Create a new script…**, delete the template, paste in
   all of `brokerage-script-loader.user.js`, and save (Ctrl/Cmd+S).
3. Chrome only: turn on **Allow User Scripts** for Tampermonkey
   (`chrome://extensions` → Tampermonkey → Details), or turn on Developer mode
   on older Chrome versions.

## Use

1. Open a brokerage search-results page (or a single listing page).
2. Click **Scripts ▾** in the bottom-right corner, or press **Alt+Shift+B**.
3. Pick a brokerage. The current site's entry is marked "✓ this site". The script
   runs as soon as you pick it.
4. Open DevTools → Console to watch progress. When it finishes, run any of these
   in the console:
   - `downloadCsv()` / `downloadJson()` saves the list of PDF links
   - `downloadAllPdfs()` downloads every PDF
   - `window.__pdfResults` holds the raw results
5. **Run again** re-runs the script (for example, after going to page 2).
   **Copy script** copies a standalone version you can paste into any console.

## Included scripts

| Brokerage | Status |
|---|---|
| Cushman & Wakefield | Verified (same patterns as `console-scraper/extract_pdfs.js`) |
| CBRE, Colliers, JLL, Avison Young | **Unverified** best-guess URL patterns. Check them in DevTools and adjust `listingLinkPattern` if they find 0 listings |
| Generic | Collects PDF links on the current page only, without following listing links |

## Add a brokerage

1. Add an entry to the `BROKERAGES` array, with `id`, `label`, `hosts`,
   `verified`, and `run: makePdfExtractor({ tag, listingLinkPattern, pdfLinkPattern })`.
2. Add a `// @match *://*.example.com/*` line to the header so the button
   appears on that site.

A brokerage that needs custom logic can set `run` to any `async` function
instead. It gets a `report(message)` callback for the panel's status line, and
the string it returns is shown when it finishes.

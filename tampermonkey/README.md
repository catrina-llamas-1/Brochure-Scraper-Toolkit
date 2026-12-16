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
| Cushman & Wakefield | Runs on [cwedm.com](https://cwedm.com/) (Cushman & Wakefield Edmonton). Listings are `/listings/<address>`, and each listing page includes its brochure PDF address. Before scanning, the script clicks **LOAD MORE** until every listing is shown. Checked on the live listings page: 345 of 345 listings returned a PDF, in about 9 minutes |
| CBRE | Listing pattern confirmed (`/properties/<type>/details/...`). Each listing is loaded in a hidden frame for up to 12 seconds (`renderWaitMs`), and its `Download Brochure` button is clicked. A live run found PDFs for 18 of 24 listings |
| Colliers, JLL, Avison Young | **Unverified** best-guess URL patterns. Check them in DevTools and adjust `listingLinkPattern` if they find 0 listings |
| Generic | Collects PDF links on the current page only, without following listing links |

## How each listing is searched

For every listing page, the extractor collects steps 1 and 2 together, and only
moves on to steps 3 and 4 if both find nothing. The `foundVia` column in the
results says which step found each document:

1. **page links**: `<a>` links in the HTML the server sends that end in
   `.pdf`, or whose text says "brochure", "flyer" and so on
2. **page source**: `.pdf` URLs anywhere in that HTML, including data embedded
   in `<script>` tags
3. **rendered page**: only for entries with `renderWaitMs`. The listing is
   opened in a hidden frame so the site's JavaScript runs, then steps 1–2 are
   repeated on the result.
4. **brochure button**: if the rendered page has no link but has an element
   labelled "Brochure" or "Flyer" (CBRE uses a plain `<div>Download Brochure</div>`),
   the script clicks it and records the address it tries to open, download or
   fetch. Nothing actually opens. If the click shows an email form instead, the
   console says the brochure is behind a form.

On a single listing page with no listings to visit, step 4 runs on the page
itself.

## When some listings have no PDF

At the end of a run the console prints a second table of every listing
without a PDF and the reason. The full per-listing report is in
`window.__listingReport`. These console helpers work with it:

| Command | What it does |
|---|---|
| `showReport()` | Shows every listing with its PDF count and outcome |
| `retryMissing()` | Re-checks only the listings without a PDF, with longer waits (24s to render, 15s after clicking). Accepts `{ waitMs, clickWait }` |
| `openMissing()` | Opens each listing without a PDF in a new tab so you can look yourself |

| Outcome | Meaning |
|---|---|
| `no brochure link or button appeared within Ns` | The listing has no brochure, or the page loaded too slowly. Try `retryMissing()`, then check the listing |
| `clicked the brochure button but saw no file or request within the wait` | The brochure was slow to respond, or it opens in a way the script can't see. Try `retryMissing()` |
| `brochure button opened a form (email field) instead of a file` | The site wants contact details before giving the PDF |
| `listing page returned HTTP …` / `error: …` | The listing page itself failed to load |
| `… (same PDF as #N)` | This listing has a PDF, but it's the same file as listing #N |

The results table has one row per listing and PDF, so listings that share a
brochure both appear.

`downloadAllPdfs()` downloads each file only once and skips any link that turns
out to be a web page rather than a file. If a file is stored on another site that won't
let the script download it, the PDF opens in a new tab instead, where you can
save it.

## "Load more" buttons

If a results page shows only some listings behind a "Load more" button, give
the brokerage's entry a `loadMoreButton` regex for the button's text (cwedm.com
uses `/^load more\b/i`). The script clicks it until the button disappears, a
click adds no listings within 15 seconds, or `maxLoadMoreClicks` (default 100)
is reached. Then it scans the listings. The panel shows how many have loaded so
far.

## Add a brokerage

1. Add an entry to the `BROKERAGES` array, with `id`, `label`, `hosts`,
   `verified`, and `run: makePdfExtractor({ tag, listingLinkPattern, pdfLinkPattern })`.
2. Add a `// @match *://*.example.com/*` line to the header so the button
   appears on that site.

A brokerage that needs custom logic can set `run` to any `async` function
instead. It gets a `report(message)` callback for the panel's status line, and
the string it returns is shown when it finishes.

// ==UserScript==
// @name         Brokerage Script Loader
// @namespace    brochure-scraper-toolkit
// @version      1.0.0
// @description  Floating picker that runs a brokerage-specific brochure/PDF extractor in the page, as if you'd pasted it into the DevTools console.
// @match        *://*.cushmanwakefield.com/*
// @match        *://*.cbre.com/*
// @match        *://*.cbre.ca/*
// @match        *://*.colliers.com/*
// @match        *://*.jll.com/*
// @match        *://*.jll.ca/*
// @match        *://*.avisonyoung.com/*
// @match        *://*.avisonyoung.ca/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/*
 * HOW IT WORKS
 * - `@grant none` makes Tampermonkey run this file directly in the page's own
 *   JavaScript context — the same context the DevTools console uses. So when
 *   you pick a brokerage, its script runs exactly as if you had pasted it into
 *   the console, and the helpers it defines (downloadCsv(), downloadJson(),
 *   downloadAllPdfs(), window.__pdfResults) are callable from the console.
 * - Scripts are stored as real functions (not strings), so they run without
 *   eval() and aren't blocked by sites whose Content-Security-Policy forbids it.
 * - A floating "Scripts" button sits in the bottom-right corner. Click it (or
 *   press Alt+Shift+B) to open the picker. Choosing a brokerage runs its script
 *   immediately; "Run again" re-runs it; "Copy" puts the script's source on your
 *   clipboard if you'd rather paste it into the console by hand.
 *
 * ADDING A BROKERAGE
 * 1. Add an entry to BROKERAGES below (see the existing ones for the shape).
 * 2. Add an `// @match` line for its domain in the header above.
 * Entries flagged `verified: false` use best-guess URL patterns that have not
 * been checked against the live site — confirm them in DevTools (Elements tab:
 * look at the hrefs of listing cards and brochure links) and adjust.
 */
(function brokerageScriptLoader() {
  "use strict";

  if (window.top !== window.self) return; // don't inject into iframes
  if (window.__brokerageLoaderInstalled) return;
  window.__brokerageLoaderInstalled = true;

  // -------------------------------------------------------------------------
  // Shared extractor: collect listing links on the current page, fetch each
  // listing's detail page, pull out PDF links, expose download helpers.
  // -------------------------------------------------------------------------
  function makePdfExtractor(config) {
    const run = pdfExtractor.bind(null, config);
    run.config = config; // kept so "Copy script" can rebuild a paste-able snippet
    return run;
  }

  // Self-contained (no outside references) so its source can be copied and
  // pasted into a console on its own.
  async function pdfExtractor({ tag, listingLinkPattern, pdfLinkPattern, delayMs = 800 }, report = () => {}) {
    {
      const log = (...a) => console.log(`[${tag}]`, ...a);
      const warn = (...a) => console.warn(`[${tag}]`, ...a);
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const absUrl = (href, base = location.href) => {
        try {
          return new URL(href, base).href;
        } catch {
          return null;
        }
      };
      const pdfLinksIn = (doc, baseUrl) => {
        const pdfs = new Set();
        doc.querySelectorAll("a[href]").forEach((a) => {
          const full = absUrl(a.getAttribute("href"), baseUrl);
          if (full && pdfLinkPattern.test(full)) pdfs.add(full);
        });
        return [...pdfs];
      };
      const titleOf = (doc) => (doc.querySelector("h1")?.textContent || "").trim();

      log("Scanning current page for listing links...");
      const listingUrls = new Set();
      if (listingLinkPattern) {
        document.querySelectorAll("a[href]").forEach((a) => {
          const full = absUrl(a.getAttribute("href"));
          if (full && listingLinkPattern.test(full)) listingUrls.add(full.split("#")[0]);
        });
      }
      listingUrls.delete(location.href.split("#")[0]);
      const urls = [...listingUrls];
      log(`Found ${urls.length} listing link(s) on this page.`);

      const results = pdfLinksIn(document, location.href).map((pdfUrl) => ({
        listingUrl: location.href,
        listingTitle: titleOf(document),
        pdfUrl,
      }));

      for (let i = 0; i < urls.length; i++) {
        const url = urls[i];
        report(`Fetching listing ${i + 1}/${urls.length}…`);
        log(`(${i + 1}/${urls.length}) Fetching ${url}`);
        try {
          const resp = await fetch(url, { credentials: "include" });
          if (!resp.ok) {
            warn(`${url} -> HTTP ${resp.status}, skipping`);
          } else {
            const doc = new DOMParser().parseFromString(await resp.text(), "text/html");
            const title = titleOf(doc);
            const pdfs = pdfLinksIn(doc, url);
            if (!pdfs.length) log(`  no PDFs found on ${url}`);
            pdfs.forEach((pdfUrl) => results.push({ listingUrl: url, listingTitle: title, pdfUrl }));
          }
        } catch (err) {
          warn(`failed to fetch ${url}:`, err);
        }
        if (i < urls.length - 1) await sleep(delayMs);
      }

      const seen = new Set();
      const deduped = results.filter((r) => !seen.has(r.pdfUrl) && seen.add(r.pdfUrl));
      log(`Done. ${deduped.length} unique PDF(s) found across ${urls.length} listing page(s).`);
      console.table(deduped);

      const saveBlob = (blob, filename) => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
      const prefix = tag.replace(/[^a-z0-9]+/gi, "_").toLowerCase();

      window.__pdfResults = deduped;
      window.downloadJson = (filename = `${prefix}_pdf_links.json`) =>
        saveBlob(new Blob([JSON.stringify(deduped, null, 2)], { type: "application/json" }), filename);
      window.downloadCsv = (filename = `${prefix}_pdf_links.csv`) => {
        const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const cols = ["listingUrl", "listingTitle", "pdfUrl"];
        const csv = [cols.join(","), ...deduped.map((r) => cols.map((k) => cell(r[k])).join(","))].join("\n");
        saveBlob(new Blob([csv], { type: "text/csv" }), filename);
      };
      window.downloadAllPdfs = async () => {
        log(`Downloading ${deduped.length} PDF(s)… allow multiple downloads if the browser asks.`);
        for (let i = 0; i < deduped.length; i++) {
          const { pdfUrl, listingTitle } = deduped[i];
          try {
            const resp = await fetch(pdfUrl, { credentials: "include" });
            if (!resp.ok) {
              warn(`(${i + 1}/${deduped.length}) HTTP ${resp.status} for ${pdfUrl}, skipping`);
            } else {
              const urlName = decodeURIComponent(pdfUrl.split("/").pop().split("?")[0]) || "document.pdf";
              const filename = listingTitle
                ? `${listingTitle.replace(/[\\/:*?"<>|]+/g, "_")}__${urlName}`
                : urlName;
              saveBlob(await resp.blob(), filename);
              log(`(${i + 1}/${deduped.length}) saved ${filename}`);
            }
          } catch (err) {
            warn(`(${i + 1}/${deduped.length}) failed to download ${pdfUrl}:`, err);
          }
          if (i < deduped.length - 1) await sleep(delayMs);
        }
        log("All downloads triggered.");
      };

      log("Results in window.__pdfResults. Run downloadCsv(), downloadJson(), or downloadAllPdfs() to save.");
      return `${deduped.length} PDF(s) from ${urls.length} listing(s). Use downloadCsv() / downloadJson() / downloadAllPdfs() in the console.`;
    }
  }

  // -------------------------------------------------------------------------
  // Brokerage registry. `hosts` is used to auto-highlight the match for the
  // current site; `run` is what executes when the entry is picked.
  // -------------------------------------------------------------------------
  const PDF = /\.pdf(\?|#|$)/i;
  const BROKERAGES = [
    {
      id: "cushman-wakefield",
      label: "Cushman & Wakefield",
      hosts: [/cushmanwakefield\.com$/i],
      verified: true, // matches cw-scraper-extension/docs/SELECTORS.md
      run: makePdfExtractor({
        tag: "cw-pdf-extractor",
        listingLinkPattern: /\/properties\/for-lease\//i,
        pdfLinkPattern: PDF,
      }),
    },
    {
      id: "cbre",
      label: "CBRE",
      hosts: [/cbre\.(com|ca)$/i],
      verified: false,
      run: makePdfExtractor({
        tag: "cbre-pdf-extractor",
        listingLinkPattern: /\/properties\/(?!search)[^?#]+/i,
        pdfLinkPattern: PDF,
      }),
    },
    {
      id: "colliers",
      label: "Colliers",
      hosts: [/colliers\.com$/i],
      verified: false,
      run: makePdfExtractor({
        tag: "colliers-pdf-extractor",
        listingLinkPattern: /\/properties\/[^?#]+/i,
        pdfLinkPattern: PDF,
      }),
    },
    {
      id: "jll",
      label: "JLL",
      hosts: [/jll\.(com|ca)$/i],
      verified: false,
      run: makePdfExtractor({
        tag: "jll-pdf-extractor",
        listingLinkPattern: /\/(listings?|property|properties)\/[^?#]+/i,
        pdfLinkPattern: PDF,
      }),
    },
    {
      id: "avison-young",
      label: "Avison Young",
      hosts: [/avisonyoung\.(com|ca)$/i],
      verified: false,
      run: makePdfExtractor({
        tag: "ay-pdf-extractor",
        listingLinkPattern: /\/properties?\/[^?#]+/i,
        pdfLinkPattern: PDF,
      }),
    },
    {
      id: "generic",
      label: "Generic — PDFs on this page only",
      hosts: [],
      verified: true,
      run: makePdfExtractor({
        tag: "generic-pdf-extractor",
        listingLinkPattern: null, // don't follow links, just scan this page
        pdfLinkPattern: PDF,
      }),
    },
  ];

  const detected = BROKERAGES.find((b) => b.hosts.some((h) => h.test(location.hostname)));

  // -------------------------------------------------------------------------
  // UI (Shadow DOM so the site's CSS can't break it and vice versa)
  // -------------------------------------------------------------------------
  const host = document.createElement("div");
  host.id = "brokerage-script-loader";
  host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
      .fab { background:#1f2937; color:#fff; border:0; border-radius:999px; padding:10px 16px;
             font-size:13px; font-weight:600; cursor:pointer; box-shadow:0 4px 14px rgba(0,0,0,.25); }
      .fab:hover { background:#111827; }
      .panel { display:none; width:300px; margin-bottom:10px; background:#fff; color:#111827;
               border:1px solid #e5e7eb; border-radius:12px; padding:14px; box-shadow:0 10px 30px rgba(0,0,0,.2); }
      .panel.open { display:block; }
      h2 { margin:0 0 4px; font-size:14px; }
      .sub { margin:0 0 12px; font-size:12px; color:#6b7280; }
      label { display:block; font-size:12px; font-weight:600; margin-bottom:4px; }
      select { width:100%; padding:8px; font-size:13px; border:1px solid #d1d5db; border-radius:8px; background:#fff; color:#111827; }
      .row { display:flex; gap:8px; margin-top:10px; }
      .row button { flex:1; padding:8px; font-size:12px; font-weight:600; border-radius:8px; cursor:pointer;
                    border:1px solid #d1d5db; background:#f9fafb; color:#111827; }
      .row button.primary { background:#2563eb; border-color:#2563eb; color:#fff; }
      .row button:disabled { opacity:.5; cursor:not-allowed; }
      .status { margin-top:10px; font-size:12px; line-height:1.4; color:#374151; min-height:16px; word-break:break-word; }
      .status.err { color:#b91c1c; }
      .warn { margin-top:8px; font-size:11px; color:#92400e; background:#fffbeb; border:1px solid #fde68a;
              border-radius:6px; padding:6px 8px; display:none; }
      .warn.show { display:block; }
      .wrap { display:flex; flex-direction:column; align-items:flex-end; }
    </style>
    <div class="wrap">
      <div class="panel" part="panel">
        <h2>Brokerage Script Loader</h2>
        <p class="sub">Pick a brokerage — its script runs in this page's console context.</p>
        <label for="pick">Brokerage script</label>
        <select id="pick">
          <option value="">— Select a brokerage —</option>
          ${BROKERAGES.map(
            (b) =>
              `<option value="${b.id}">${b.label}${b.verified ? "" : " (unverified)"}${
                b === detected ? " ✓ this site" : ""
              }</option>`
          ).join("")}
        </select>
        <div class="warn" id="warn">URL patterns for this brokerage haven't been checked against the live site yet. If it finds 0 listings, adjust its <code>listingLinkPattern</code> in the userscript.</div>
        <div class="row">
          <button class="primary" id="rerun" disabled>Run again</button>
          <button id="copy" disabled>Copy script</button>
        </div>
        <div class="status" id="status"></div>
      </div>
      <button class="fab" id="fab" title="Alt+Shift+B">Scripts ▾</button>
    </div>
  `;
  document.body.appendChild(host);

  const $ = (sel) => root.querySelector(sel);
  const panel = $(".panel");
  const pick = $("#pick");
  const rerun = $("#rerun");
  const copy = $("#copy");
  const status = $("#status");
  const warnBox = $("#warn");
  let running = false;

  const setStatus = (msg, isErr = false) => {
    status.textContent = msg;
    status.classList.toggle("err", isErr);
  };
  const selected = () => BROKERAGES.find((b) => b.id === pick.value);
  const togglePanel = (force) => panel.classList.toggle("open", force);

  async function runSelected() {
    const b = selected();
    if (!b || running) return;
    running = true;
    pick.disabled = rerun.disabled = true;
    setStatus(`Running ${b.label}… (open DevTools → Console to watch)`);
    console.log(`%c[brokerage-loader] Running "${b.label}" script`, "font-weight:bold;color:#2563eb");
    try {
      const summary = await b.run(setStatus);
      setStatus(summary || "Done — see the console.");
    } catch (err) {
      console.error("[brokerage-loader]", err);
      setStatus(`Error: ${err.message || err}`, true);
    } finally {
      running = false;
      pick.disabled = false;
      rerun.disabled = !selected();
    }
  }

  function scriptSource(b) {
    // Rebuild a standalone, paste-able console snippet for the chosen brokerage.
    const c = b.run.config;
    return `(${pdfExtractor.toString()})({
  tag: ${JSON.stringify(c.tag)},
  listingLinkPattern: ${c.listingLinkPattern ? c.listingLinkPattern.toString() : "null"},
  pdfLinkPattern: ${c.pdfLinkPattern.toString()},
  delayMs: ${c.delayMs ?? 800},
});`;
  }

  pick.addEventListener("change", () => {
    const b = selected();
    warnBox.classList.toggle("show", !!b && !b.verified);
    copy.disabled = !b;
    rerun.disabled = !b;
    if (b) runSelected(); // selecting an option runs the script immediately
    else setStatus("");
  });
  rerun.addEventListener("click", runSelected);
  copy.addEventListener("click", async () => {
    const b = selected();
    if (!b) return;
    try {
      await navigator.clipboard.writeText(scriptSource(b));
      setStatus("Script copied — paste it into the DevTools console.");
    } catch {
      console.log(scriptSource(b));
      setStatus("Clipboard blocked; script source printed to the console instead.", true);
    }
  });
  $("#fab").addEventListener("click", () => togglePanel());
  document.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && e.code === "KeyB") togglePanel();
  });
})();

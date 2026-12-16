// ==UserScript==
// @name         Brokerage Script Loader
// @namespace    brochure-scraper-toolkit
// @version      1.0.0
// @description  Floating picker that runs a brokerage-specific brochure/PDF extractor in the page, as if you'd pasted it into the DevTools console.
// @match        *://cwedm.com/*
// @match        *://*.cwedm.com/*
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
  //
  // For each listing page it collects:
  //   1. <a href> links in the HTML the server returns, and
  //   2. PDF URLs anywhere in that HTML's text (embedded JSON, data attributes,
  //      escaped URLs inside <script> tags);
  //   and only if both find nothing, moves on to:
  //   3. if `renderWaitMs` is set: load the listing in a hidden same-origin
  //      iframe so the site's JavaScript runs, then scan the rendered page.
  //      If it has a brochure *button* rather than a link (CBRE's is a <div>),
  //      click it and capture the address it opens, navigates to or fetches.
  async function pdfExtractor(
    {
      tag,
      listingLinkPattern,
      pdfLinkPattern,
      delayMs = 800,
      renderWaitMs = 0,
      clickWaitMs = 5000,
      loadMoreButton = null, // regex for a "Load more" button's text; clicked until every listing is shown
      maxLoadMoreClicks = 100,
    },
    report = () => {}
  ) {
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
      // Short link labels that name a document. Deliberately narrow: words like
      // "marketing" matched CBRE's site-wide "Emerald Creative" services link.
      const BROCHURE_WORDS = /brochure|flyer|offering memorandum|download pdf|\bpdf\b/i;

      // Every link on the page you started from. A link that is also on each
      // listing page (menu, footer, language switcher) is site navigation, not
      // that listing's brochure, so label-only matches against it are ignored.
      const siteChrome = new Set();
      document.querySelectorAll("a[href]").forEach((a) => {
        const full = absUrl(a.getAttribute("href"));
        if (full) siteChrome.add(full.split("#")[0]);
      });

      // 1. Anchor links: anything matching the PDF pattern, plus links whose
      //    own short label says "brochure"/"flyer"/etc. (some sites serve PDFs
      //    from URLs without a .pdf extension). Label-only matches are skipped
      //    when they sit in the site's header/nav/footer, or (with
      //    `ignoreChrome`) when the same link is on the page you started from.
      //    `allowLabels: false` keeps only real .pdf links (used for a results
      //    page, whose own brochure-ish links are never a listing's brochure).
      const docLinksIn = (doc, baseUrl, ignoreChrome = false, allowLabels = true) => {
        const found = new Set();
        doc.querySelectorAll("a[href]").forEach((a) => {
          const raw = a.getAttribute("href") || "";
          if (!raw || raw.startsWith("#") || /^(javascript|mailto|tel):/i.test(raw)) return;
          const full = absUrl(raw, baseUrl);
          if (!full) return;
          if (pdfLinkPattern.test(full)) return found.add(full);
          const label = `${a.textContent} ${a.getAttribute("aria-label") || ""} ${a.getAttribute("title") || ""}`
            .replace(/\s+/g, " ")
            .trim();
          if (!allowLabels || !label || label.length > 60 || !BROCHURE_WORDS.test(label)) return;
          if (full.split("#")[0] === baseUrl.split("#")[0]) return;
          if (a.closest("header, nav, footer, [role=navigation], [role=contentinfo], [role=banner]")) return;
          if (ignoreChrome && siteChrome.has(full.split("#")[0])) return;
          found.add(full);
        });
        return [...found];
      };

      // 2. Raw-text scan for PDF URLs (un-escaping JSON-style "\/" and "\u002F").
      const pdfUrlsInText = (text, baseUrl) => {
        const clean = text.replace(/\\u002[fF]/g, "/").replace(/\\\//g, "/").replace(/&amp;/g, "&");
        const re = /(?:https?:\/\/|\/)[^\s"'<>\\(){}|^`]*?\.pdf(?:\?[^\s"'<>\\(){}|^`]*)?(?=[\s"'<>\\(){}|^`]|$)/gi;
        const found = new Set();
        for (const m of clean.match(re) || []) {
          const full = absUrl(m, baseUrl);
          if (full) found.add(full);
        }
        return [...found];
      };

      const titleOf = (doc) => (doc.querySelector("h1")?.textContent || "").trim();

      // Brochure buttons that aren't links, e.g. CBRE's
      // <div class="sc-…">Download Brochure</div>: the PDF address only exists
      // inside the site's click handler. Returns the innermost elements whose
      // own text names a brochure.
      const brochureTriggersIn = (doc) => {
        const out = [];
        doc.body?.querySelectorAll("div,span,button,a,p,li,[role=button]").forEach((el) => {
          const text = (el.textContent || "").trim();
          if (!text || text.length > 60 || !/brochure|flyer/i.test(text)) return;
          if (el.tagName === "A" && el.getAttribute("href") && !/^(#|javascript:)/i.test(el.getAttribute("href"))) return;
          // keep only the deepest match (skip wrappers whose child also matches)
          if ([...el.children].some((c) => /brochure|flyer/i.test(c.textContent || ""))) return;
          out.push(el);
        });
        return out.slice(0, 3);
      };

      // Click brochure buttons inside `win` and record every address the click
      // tries to reach: window.open, navigations/downloads, dynamically clicked
      // <a> elements, and fetch/XHR responses that are PDFs (or JSON holding PDF
      // URLs). Navigations are cancelled so nothing actually opens.
      const clickAndCapture = async (win, triggers, baseUrl, waitMs = 5000) => {
        const captured = new Set();
        const record = (u) => {
          const full = u && absUrl(String(u), baseUrl);
          if (!full || /^(about|blob|data|javascript):/i.test(full) || full === baseUrl) return;
          captured.add(full);
        };
        const restore = [];
        const patch = (obj, key, value) => {
          if (!obj) return;
          const orig = obj[key];
          obj[key] = value(orig);
          restore.push(() => (obj[key] = orig));
        };
        const inspectResponse = async (url, contentType, readText) => {
          if (/pdf|octet-stream/i.test(contentType) || pdfLinkPattern.test(url)) return record(url);
          if (/json|text\/plain/i.test(contentType)) {
            try {
              pdfUrlsInText(await readText(), url).forEach(record);
            } catch {}
          }
        };

        patch(win, "open", () => (u) => {
          record(u);
          const loc = { assign: record, replace: record };
          Object.defineProperty(loc, "href", { set: record, get: () => "" });
          const fake = { close() {}, focus() {}, blur() {}, document: { write() {}, close() {} } };
          Object.defineProperty(fake, "location", { get: () => loc, set: record });
          return fake;
        });
        patch(win.HTMLAnchorElement?.prototype, "click", (orig) =>
          function () {
            const href = this.getAttribute("href");
            if (href && !href.startsWith("#")) return record(this.href);
            return orig.call(this);
          }
        );
        patch(win, "fetch", (orig) => async (...args) => {
          const res = await orig.apply(win, args);
          try {
            const c = res.clone();
            inspectResponse(res.url || String(args[0]?.url || args[0]), res.headers.get("content-type") || "", () => c.text());
          } catch {}
          return res;
        });
        const xhrProto = win.XMLHttpRequest?.prototype;
        patch(xhrProto, "open", (orig) =>
          function (method, url, ...rest) {
            this.addEventListener("load", () => {
              let text = null;
              try {
                text = this.responseType === "" || this.responseType === "text" ? this.responseText : null;
              } catch {}
              inspectResponse(this.responseURL || String(url), this.getResponseHeader("content-type") || "", async () => text || "");
            });
            return orig.call(this, method, url, ...rest);
          }
        );
        const onClick = (e) => {
          const a = e.target?.closest?.("a[href]");
          if (a && !a.getAttribute("href").startsWith("#")) {
            record(a.href);
            e.preventDefault();
          }
        };
        win.document.addEventListener("click", onClick, true);
        const onNavigate = (e) => {
          if (e.destination?.url && e.destination.url !== win.location.href) {
            record(e.destination.url);
            if (e.cancelable) e.preventDefault();
          }
        };
        win.navigation?.addEventListener("navigate", onNavigate);

        try {
          for (const el of triggers) {
            el.click();
            await sleep(300);
          }
          const until = Date.now() + waitMs;
          while (Date.now() < until && !captured.size) await sleep(250);
          if (captured.size) await sleep(750); // let any follow-up requests land
        } finally {
          restore.forEach((f) => f());
          win.document.removeEventListener("click", onClick, true);
          win.navigation?.removeEventListener("navigate", onNavigate);
        }
        const gated = !captured.size && !!win.document.querySelector("input[type=email]");
        return { links: [...captured], gated };
      };

      // 3. Render in a hidden iframe, wait for links or a brochure button, and
      //    click the button if there is no link.
      const scanRendered = (url, waitMs = renderWaitMs, clickWait = clickWaitMs) =>
        new Promise((resolve) => {
          const frame = document.createElement("iframe");
          frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1280px;height:900px;visibility:hidden;";
          frame.setAttribute("aria-hidden", "true");
          let timer = null;
          let poll = null;
          let done = false;
          const finish = (out) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearInterval(poll);
            frame.remove();
            resolve(out);
          };
          const scan = () => {
            let doc;
            try {
              doc = frame.contentDocument;
            } catch {
              return { blocked: true };
            }
            if (!doc || !doc.documentElement || doc.location.href === "about:blank") return null;
            const links = new Set([
              ...docLinksIn(doc, url, true),
              ...pdfUrlsInText(doc.documentElement.outerHTML, url),
            ]);
            return { title: titleOf(doc), links: [...links], triggers: brochureTriggersIn(doc) };
          };
          frame.addEventListener("load", () => {
            if (poll) return;
            poll = setInterval(async () => {
              const r = scan();
              if (!r) return;
              if (r.blocked || r.links.length) return finish({ ...r, via: "rendered page" });
              if (r.triggers.length) {
                clearInterval(poll);
                clearTimeout(timer);
                log(`  clicking "${r.triggers[0].textContent.trim()}" and watching where it goes…`);
                try {
                  const c = await clickAndCapture(frame.contentWindow, r.triggers, url, clickWait);
                  finish({ title: r.title, links: c.links, gated: c.gated, clicked: true, via: "brochure button" });
                } catch (err) {
                  warn("  clicking the brochure button failed:", err);
                  finish({ title: r.title, links: [] });
                }
              }
            }, 500);
          });
          timer = setTimeout(() => finish({ ...(scan() || { title: "", links: [] }), timedOut: true }), waitMs);
          frame.src = url;
          document.body.appendChild(frame);
        });

      const collectListingUrls = () => {
        const found = new Set();
        if (!listingLinkPattern) return found;
        document.querySelectorAll("a[href]").forEach((a) => {
          const full = absUrl(a.getAttribute("href"));
          if (full && listingLinkPattern.test(full)) found.add(full.split("#")[0]);
        });
        return found;
      };

      // Keep clicking the site's "Load more" button until it disappears, stops
      // adding listings, or maxLoadMoreClicks is reached.
      if (loadMoreButton && listingLinkPattern) {
        const findButton = () =>
          [...document.querySelectorAll("button, a, [role=button]")].find((el) => {
            if (el.closest("#brokerage-script-loader") || el.disabled) return false;
            const text = (el.textContent || "").replace(/\s+/g, " ").trim();
            return text.length < 80 && loadMoreButton.test(text) && el.getClientRects().length > 0;
          });
        let clicks = 0;
        let count = collectListingUrls().size;
        while (clicks < maxLoadMoreClicks) {
          const btn = findButton();
          if (!btn) break;
          const label = btn.textContent.replace(/\s+/g, " ").trim();
          report(`Loading more listings (${count} so far)…`);
          log(`Clicking "${label}" (${count} listing(s) loaded so far)…`);
          btn.scrollIntoView({ block: "center" });
          btn.click();
          clicks++;
          // wait up to 15s for new listing links to appear
          let grew = false;
          for (let t = 0; t < 60; t++) {
            await sleep(250);
            const now = collectListingUrls().size;
            if (now > count) {
              await sleep(400); // let the rest of the batch render
              count = collectListingUrls().size;
              grew = true;
              break;
            }
          }
          if (!grew) {
            warn(`"${label}" didn't add any listings after 15s; stopping.`);
            break;
          }
        }
        if (clicks >= maxLoadMoreClicks && findButton())
          warn(`Stopped after ${maxLoadMoreClicks} "load more" clicks; some listings may still be unloaded.`);
        log(`All listings loaded (${count}) after ${clicks} "load more" click(s).`);
      }

      log("Scanning current page for listing links...");
      const listingUrls = collectListingUrls();
      listingUrls.delete(location.href.split("#")[0]);
      const urls = [...listingUrls];
      log(`Found ${urls.length} listing link(s) on this page.`);

      const results = [];
      const add = (listingUrl, listingTitle, links, foundVia) =>
        links.forEach((pdfUrl) => results.push({ listingUrl, listingTitle, pdfUrl, foundVia }));

      // The current page itself (works on a single listing page too).
      add(
        location.href,
        titleOf(document),
        [...new Set([...docLinksIn(document, location.href, false, !urls.length), ...pdfUrlsInText(document.documentElement.outerHTML, location.href)])],
        "current page"
      );

      if (!results.length && !urls.length) {
        const triggers = brochureTriggersIn(document);
        if (triggers.length) {
          log(`Clicking "${triggers[0].textContent.trim()}" on this page and watching where it goes…`);
          const c = await clickAndCapture(window, triggers, location.href);
          add(location.href, titleOf(document), c.links, "brochure button");
        }
      }

      // Checks one listing and returns what happened, so every listing ends up
      // in the report with a reason, not just the ones that produced a PDF.
      let framingBlocked = false;
      const processListing = async (url, waitMs = renderWaitMs, clickWait = clickWaitMs) => {
        let title = "";
        let links = [];
        let via = "";
        let outcome = "";
        const resp = await fetch(url, { credentials: "include" });
        if (!resp.ok) {
          warn(`${url} -> HTTP ${resp.status}`);
          outcome = `listing page returned HTTP ${resp.status}`;
        } else {
          const html = await resp.text();
          const doc = new DOMParser().parseFromString(html, "text/html");
          title = titleOf(doc);
          // Collect both, so a listing that links an unrelated PDF (e.g. a
          // municipal "Map" PDF on cwedm.com) still gets its own brochure.
          const fromLinks = docLinksIn(doc, url, true);
          const fromSource = pdfUrlsInText(html, url).filter((u) => !fromLinks.includes(u));
          links = [...fromLinks, ...fromSource];
          via = fromLinks.length && fromSource.length ? "page links + source" : fromLinks.length ? "page links" : "page source";
        }
        if (!links.length && resp.ok && renderWaitMs && !framingBlocked) {
          log(`  nothing in the server HTML, rendering in a hidden frame (up to ${waitMs / 1000}s)…`);
          const r = await scanRendered(url, waitMs, clickWait);
          if (r.blocked) {
            framingBlocked = true;
            warn("  this site won't let its pages load in a frame; skipping rendering for the remaining listings.");
            outcome = "site blocked loading the listing in a frame";
          } else {
            title = r.title || title;
            links = r.links;
            via = r.via || "rendered page";
            if (r.gated) outcome = "brochure button opened a form (email field) instead of a file";
            else if (!links.length && r.clicked) outcome = "clicked the brochure button but saw no file or request within the wait";
            else if (!links.length) outcome = `no brochure link or button appeared within ${waitMs / 1000}s`;
          }
        } else if (!links.length && resp.ok) {
          outcome = "no brochure link in the page";
        }
        if (links.length) outcome = `found via ${via}`;
        return { title, links, via, outcome };
      };

      const report_ = []; // one row per listing
      for (let i = 0; i < urls.length; i++) {
        const url = urls[i];
        report(`Checking listing ${i + 1}/${urls.length}…`);
        log(`(${i + 1}/${urls.length}) Fetching ${url}`);
        let r;
        try {
          r = await processListing(url);
        } catch (err) {
          warn(`failed to process ${url}:`, err);
          r = { title: "", links: [], via: "", outcome: `error: ${err.message || err}` };
        }
        log(r.links.length ? `  ${r.links.length} document(s) found (${r.via})` : `  no PDFs: ${r.outcome}`);
        add(url, r.title, r.links, r.via);
        report_.push({ "#": i + 1, listingTitle: r.title, listingUrl: url, pdfs: r.links.length, outcome: r.outcome });
        if (i < urls.length - 1) await sleep(delayMs);
      }

      // Results keep one row per listing+PDF, so two listings that share a
      // brochure both stay in the list. Downloads are de-duplicated by URL.
      const seen = new Set();
      const deduped = results.filter((r) => {
        const key = `${r.listingUrl}|${r.pdfUrl}`;
        return !seen.has(key) && seen.add(key);
      });
      const uniquePdfs = new Set(deduped.map((r) => r.pdfUrl));

      // Flag listings whose PDF is the same file another listing already has.
      const firstOwner = new Map();
      deduped.forEach((r) => firstOwner.has(r.pdfUrl) || firstOwner.set(r.pdfUrl, r.listingUrl));
      report_.forEach((row) => {
        const mine = deduped.filter((r) => r.listingUrl === row.listingUrl);
        const shared = mine.filter((r) => firstOwner.get(r.pdfUrl) !== row.listingUrl);
        if (mine.length && shared.length === mine.length) {
          const other = report_.find((x) => x.listingUrl === firstOwner.get(shared[0].pdfUrl));
          row.outcome += ` (same PDF as #${other ? other["#"] : "?"})`;
        }
      });

      const withPdf = report_.filter((r) => r.pdfs).length;
      log(
        `Done. ${withPdf}/${urls.length} listing(s) have a PDF; ${uniquePdfs.size} unique PDF file(s).`
      );
      console.table(deduped);
      const missing = report_.filter((r) => !r.pdfs);
      if (missing.length) {
        warn(`${missing.length} listing(s) without a PDF, and why:`);
        console.table(missing);
        log("Run retryMissing() to re-check just these with longer waits, or open them with openMissing().");
      }

      window.__listingReport = report_;
      window.showReport = () => console.table(report_);
      window.openMissing = () =>
        report_.filter((r) => !r.pdfs).forEach((r) => window.open(r.listingUrl, "_blank"));
      window.retryMissing = async ({ waitMs = Math.max(renderWaitMs, 12000) * 2, clickWait = 15000 } = {}) => {
        const todo = report_.filter((r) => !r.pdfs);
        log(`Retrying ${todo.length} listing(s) (render up to ${waitMs / 1000}s, wait ${clickWait / 1000}s after clicking)…`);
        for (const row of todo) {
          log(`(#${row["#"]}) ${row.listingUrl}`);
          try {
            const r = await processListing(row.listingUrl, waitMs, clickWait);
            row.outcome = r.outcome;
            row.pdfs = r.links.length;
            row.listingTitle = r.title || row.listingTitle;
            r.links.forEach((pdfUrl) => {
              if (!deduped.some((d) => d.listingUrl === row.listingUrl && d.pdfUrl === pdfUrl))
                deduped.push({ listingUrl: row.listingUrl, listingTitle: row.listingTitle, pdfUrl, foundVia: `${r.via} (retry)` });
            });
            log(r.links.length ? `  ${r.links.length} document(s) found on retry` : `  still none: ${r.outcome}`);
          } catch (err) {
            warn("  retry failed:", err);
          }
          await sleep(delayMs);
        }
        const left = report_.filter((r) => !r.pdfs);
        log(`Retry done. ${report_.length - left.length}/${report_.length} listing(s) have a PDF.`);
        if (left.length) console.table(left);
      };

      if (!deduped.length && urls.length) {
        warn(
          "No documents found. Open one listing, click its brochure button with DevTools → Network open, " +
            "and note the request URL; that tells us where this site keeps its PDFs."
        );
      }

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
        const cols = ["listingUrl", "listingTitle", "pdfUrl", "foundVia"];
        const csv = [cols.join(","), ...deduped.map((r) => cols.map((k) => cell(r[k])).join(","))].join("\n");
        saveBlob(new Blob([csv], { type: "text/csv" }), filename);
      };
      window.downloadAllPdfs = async () => {
        const seenPdf = new Set();
        const files = deduped.filter((r) => !seenPdf.has(r.pdfUrl) && seenPdf.add(r.pdfUrl));
        log(`Downloading ${files.length} PDF(s)… allow multiple downloads if the browser asks.`);
        for (let i = 0; i < files.length; i++) {
          const { pdfUrl, listingTitle } = files[i];
          try {
            // Send cookies only to this site. Public file hosts (e.g. the Supabase
            // storage cwedm.com uses) reject cross-site requests that carry them.
            const sameSite = new URL(pdfUrl).origin === location.origin;
            const resp = await fetch(pdfUrl, { credentials: sameSite ? "include" : "omit" });
            if (!resp.ok) {
              warn(`(${i + 1}/${files.length}) HTTP ${resp.status} for ${pdfUrl}, skipping`);
            } else {
              const type = resp.headers.get("content-type") || "";
              if (/text\/html/i.test(type)) {
                warn(`(${i + 1}/${files.length}) ${pdfUrl} is a web page, not a file, skipping`);
                continue;
              }
              let urlName = decodeURIComponent(pdfUrl.split("/").pop().split("?")[0]) || "document";
              if (/pdf/i.test(type) && !/\.pdf$/i.test(urlName)) urlName += ".pdf";
              const filename = listingTitle
                ? `${listingTitle.replace(/[\\/:*?"<>|]+/g, "_")}__${urlName}`
                : urlName;
              saveBlob(await resp.blob(), filename);
              log(`(${i + 1}/${files.length}) saved ${filename}`);
            }
          } catch (err) {
            // Usually the file host doesn't allow scripts on this site to read it.
            // Fall back to letting the browser open it in a new tab.
            warn(`(${i + 1}/${files.length}) couldn't fetch ${pdfUrl} (${err.message || err}); opening it in a new tab instead`);
            const a = document.createElement("a");
            a.href = pdfUrl;
            a.target = "_blank";
            a.rel = "noopener";
            document.body.appendChild(a);
            a.click();
            a.remove();
          }
          if (i < files.length - 1) await sleep(delayMs);
        }
        log("All downloads triggered.");
      };

      log("Results in window.__pdfResults. Run downloadCsv(), downloadJson(), or downloadAllPdfs() to save.");
      const missNote = missing.length ? ` ${missing.length} without: run showReport() to see why.` : "";
      return `${withPdf}/${urls.length} listing(s) have a PDF (${uniquePdfs.size} unique file(s)).${missNote} Save with downloadCsv() / downloadJson() / downloadAllPdfs().`;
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
      hosts: [/(^|\.)cwedm\.com$/i],
      verified: true,
      run: makePdfExtractor({
        tag: "cw-pdf-extractor",
        // Checked on cwedm.com: listings are /listings/<address-slug>
        // (e.g. /listings/10144-150-street-edmonton). Filter links like
        // /listings?division=Office don't match. Each listing page includes its
        // brochure's address (a Supabase storage URL ending in .pdf) in the HTML.
        listingLinkPattern: /\/listings\/[^/?#]+/i,
        // The listings page shows 12 at a time behind "LOAD MORE (321 REMAINING)".
        loadMoreButton: /^load more\b/i,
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
        // Confirmed from a live run: listings look like
        // /properties/office/details/CA-Plus-4507/rice-howard-place-tower-1-...
        listingLinkPattern: /\/properties\/[^/?#]+\/details\//i,
        pdfLinkPattern: PDF,
        // CBRE's server HTML has no brochure links, and the brochure control is
        // a <div>Download Brochure</div> with a click handler. Setting
        // renderWaitMs renders each listing in a hidden frame, then clicks that
        // button and captures the PDF address it opens or fetches.
        renderWaitMs: 12000,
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
  renderWaitMs: ${c.renderWaitMs ?? 0},
  clickWaitMs: ${c.clickWaitMs ?? 5000},
  loadMoreButton: ${c.loadMoreButton ? c.loadMoreButton.toString() : "null"},
  maxLoadMoreClicks: ${c.maxLoadMoreClicks ?? 100},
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

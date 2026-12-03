/**
 * Offer panel — the conversion surface for a site that is live but unbought.
 *
 * Source of truth: yourdataweb/site-components (offer-panel.css, offer-panel.js).
 * Vendored into every site by scripts/sync-shared.mjs and pinned by src/components.lock.
 *
 * The situation this serves: the business has a finished website it did not commission.
 * The site is live for a fixed period, then it comes down unless they buy. This panel is
 * where that fact is stated and where the decision is made.
 *
 * Read from the site's data file (src/data.json), emitted into #sm-offer-config by the
 * site's build:
 *   offerEnds   ISO date (YYYY-MM-DD) the site stops being offered. Drives the printed
 *               date, the day count and the urgency colouring — one value, three outputs.
 *   buyUrl      optional checkout override. When absent the shared checkout is used,
 *               with the site identified by client_reference_id.
 *   offerEmail  contact address for the secondary action.
 *
 * Copy lives in each locale's dictionary under `offer`, so translations ride with the
 * rest of the site and no extra request is needed to render the panel.
 *
 * Behaviour:
 *   - Nothing on load. The site is the pitch; the card is an interruption, not a gate.
 *   - The card appears on the first scroll past 30 %, or after 5 s — whichever is first.
 *   - NO backdrop: the container ignores pointer events, so the page keeps scrolling
 *     and stays clickable behind the card. The offer must never read as a paywall.
 *   - Closing the card (X, Escape, or the CTA) reveals a sticky top bar: price,
 *     deadline, exit, CTA and an expander. The bar is the state after the decision is
 *     deferred, so the visitor keeps the website and keeps the offer in view.
 *   - The bar's expander shows the same detail as the card, including the Conditions
 *     link, which opens the terms page at the visitor's own language.
 *   - Closing state is remembered per tab (sessionStorage).
 *   - With JavaScript off nothing renders and the site stays fully readable.
 *
 * Paid sites show neither surface. Before anything is built, the live host is
 * asked whether the site has been bought; a site with `paid: true` gets no card
 * and no bar at all. The lookup is advisory: if it fails, is slow, or says
 * anything but `true`, the site behaves exactly as an unbought one.
 */
(function () {
  "use strict";

  var KEY = "sm-offer-closed-v3";
  var SCROLL_AT = 0.30;
  var SHOW_AFTER_MS = 5000;

  /* One checkout for the fleet; the site is named in client_reference_id so a
     payment can be traced back to the business it was for. */
  var CHECKOUT = "https://buy.stripe.com/9B628kbNpdbN4kE6SMcAo01";
  /* Terms page carries one section per language; the link follows the page. */
  var TERMS = "https://websites.datarellie.com/conditions.html";
  var SALES_MAIL = "mailto:static-websites@datarellie.com";

  /* The registry answers ownership; the panel is only for a site still unbought.
     Both values come from the live host, so a renamed subdomain cannot ask about
     a different site. Only the first two labels of the host identify the site
     (afysvilanova.vilanovailageltru.info). */
  var REGISTRY = "https://websites.datarellie.com/websites";
  var LOOKUP_MS = 3000;

  function readConfig() {
    var el = document.getElementById("sm-offer-config");
    if (!el) return null;
    try { return JSON.parse(el.textContent); } catch (e) { return null; }
  }

  /* The page's own language, so the terms open where the visitor can read them. */
  function pageLang() {
    var l = (document.documentElement.getAttribute("lang") || "ca").toLowerCase().split("-")[0];
    return /^(ca|es|en)$/.test(l) ? l : "ca";
  }

  /* Stripe rejects dots in client_reference_id, so the host becomes
     afysvilanova_vilanovailageltru_info. Derived from the live host rather than
     stored per site: a renamed subdomain cannot leave a stale reference behind. */
  function clientReference() {
    var host = String(location.hostname || "").replace(/^www\./, "");
    if (host) return host.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").toLowerCase();
    return "";
  }

  /* "afysvilanova" out of "afysvilanova.vilanovailageltru.info". */
  function siteSubdomain() {
    var host = String(location.hostname || "").replace(/^www\./, "");
    var parts = host.split(".");
    return parts.length > 2 ? parts[0] : "";
  }

  /* "vilanovailageltru.info": the wildcard parent, not the site itself. */
  function siteDomain() {
    var host = String(location.hostname || "").replace(/^www\./, "");
    var parts = host.split(".");
    return parts.length > 2 ? parts.slice(1).join(".") : "";
  }

  /* Resolves true only when the registry says this very site was bought. Every
     other outcome — no answer, network error, malformed body, a different site,
     `paid` absent or false — resolves false, so an unbought site keeps its offer
     and a registry outage can never hide the offer from a visitor. */
  function paidPromise() {
    var sub = siteSubdomain();
    var dom = siteDomain();
    if (!sub || !dom) return Promise.resolve(false);

    var url = REGISTRY +
      "?domain=" + encodeURIComponent(dom) +
      "&subdomain=" + encodeURIComponent(sub);

    var request;
    try {
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      request = fetch(url, { mode: "cors", credentials: "omit", cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined });
      setTimeout(function () { if (ctrl) ctrl.abort(); }, LOOKUP_MS);
    } catch (e) {
      return Promise.resolve(false);
    }

    return request.then(function (res) {
      if (!res || !res.ok) return false;
      return res.json();
    }).then(function (body) {
      var list = body && body.websites;
      if (!Array.isArray(list)) return false;
      /* Match the record itself rather than trusting order: the query is ours, but
         the answer is the server's. */
      return list.some(function (w) {
        return w && w.paid === true &&
          String(w.subdomain || "").toLowerCase() === sub.toLowerCase() &&
          String(w.domain || "").toLowerCase() === dom.toLowerCase();
      });
    }).then(null, function () { return false; });
  }

  function checkoutHref(cfg) {
    if (cfg.buyUrl) return cfg.buyUrl;
    var ref = clientReference();
    return CHECKOUT + (ref ? "?client_reference_id=" + encodeURIComponent(ref) : "");
  }

  function daysLeft(iso) {
    if (!iso) return null;
    var end = new Date(iso + "T23:59:59").getTime();
    if (isNaN(end)) return null;
    var d = Math.ceil((end - Date.now()) / 86400000);
    return d < 0 ? 0 : d;
  }

  function closed() {
    try { return sessionStorage.getItem(KEY) === "1"; } catch (e) { return false; }
  }
  function remember() {
    try { sessionStorage.setItem(KEY, "1"); } catch (e) { /* private mode */ }
  }

  /* The footer is the Conditions link and nothing else. Assembled here rather than
     trusted out of the dictionary, so no locale file can inject markup. */
  function termsHtml(t, cls) {
    var label = t.termsLabel || "Condicions";
    var href = (t.termsHrefBase || TERMS) + "#" + pageLang();
    return '<a class="' + cls + '" href="' + href + '" target="_blank" rel="noopener">' + label + "</a>";
  }

  function featuresHtml(t) {
    return (t.features || []).map(function (f) { return "<li>" + f + "</li>"; }).join("");
  }

  function priceRows(t, cls) {
    return '<div class="' + cls + '">' +
      '<div class="' + cls.replace(/s$/, "") + '__row ' + cls.replace(/s$/, "") + '__row--was" data-row="was">' +
        "<span>" + t.priceWasLabel + "</span><span>" + t.priceWas + "</span>" +
      "</div>" +
      '<div class="' + cls.replace(/s$/, "") + '__row ' + cls.replace(/s$/, "") + '__row--now" data-row="now">' +
        "<span>" + t.priceNowLabel + "</span><span>" + t.priceNow + "</span>" +
      "</div>" +
    "</div>";
  }

  /* ---- the card ---------------------------------------------------------- */
  function buildCard(cfg, t) {
    var days = daysLeft(cfg.offerEnds);
    var href = checkoutHref(cfg);

    var el = document.createElement("div");
    el.className = "om";
    el.id = "sm-offer-card";
    el.setAttribute("role", "dialog");
    /* Not modal: the page behind stays operable, so it is announced as a dialog
       that does not trap anything. */
    el.setAttribute("aria-modal", "false");
    el.setAttribute("aria-labelledby", "sm-offer-title");
    el.innerHTML =
      '<div class="om__card">' +
        '<button class="om__close" type="button" aria-label="' + t.close + '">' +
          '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>' +
        "</button>" +
        '<p class="om__kicker">' + t.kicker + "</p>" +
        '<h2 class="om__title" id="sm-offer-title">' + t.title + "</h2>" +

        '<div class="om__prices">' +
          '<div class="om__row om__row--was"><span>' + t.priceWasLabel + "</span><span>" + t.priceWas + "</span></div>" +
          '<div class="om__row om__row--now"><span>' + t.priceNowLabel + "</span><span>" + t.priceNow +
            (t.priceNowNote ? "<small>" + t.priceNowNote + "</small>" : "") + "</span></div>" +
        "</div>" +
        (t.priceEquiv ? '<p class="om__equiv">' + t.priceEquiv + "</p>" : "") +

        (t.features && t.features.length
          ? '<button class="om__more" type="button" aria-expanded="false" aria-controls="om-features">' +
              "<span>" + (t.more || "Saber més") + "</span>" +
              '<svg viewBox="0 0 8 5" width="9" height="6" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M.8.9 4 4.1 7.2.9"/></svg>' +
            "</button>" +
            '<ul class="om__features" id="om-features">' + featuresHtml(t) + "</ul>"
          : "") +

        (cfg.offerEnds
          ? '<div class="om__when">' +
              '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/></svg>' +
              "<div>" + t.until + " <strong>" + cfg.offerEndsLabel + "</strong>" +
                (days !== null ? '<span class="om__days">' + t.days.replace("{n}", days) + "</span>" : "") +
              "</div>" +
            "</div>"
          : "") +

        '<div class="om__actions">' +
          '<a class="om__cta" href="' + href + '" target="_blank" rel="noopener">' + t.cta +
            '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12 5.5 5.5L20 6.5"/></svg>' +
          "</a>" +
          '<a class="om__secondary" href="' + (cfg.offerEmail ? "mailto:" + cfg.offerEmail : SALES_MAIL) + '">' + t.contact + "</a>" +
        "</div>" +
        '<p class="om__foot">' + termsHtml(t, "om__terms") + "</p>" +
      "</div>";
    return el;
  }

  /* ---- the sticky bar ---------------------------------------------------- */
  function buildBar(cfg, t) {
    var days = daysLeft(cfg.offerEnds);
    var href = checkoutHref(cfg);

    var el = document.createElement("section");
    el.className = "obar";
    el.id = "sm-offer-bar";
    el.setAttribute("aria-label", t.barLabel || t.kicker);
    el.innerHTML =
      '<div class="obar__bar">' +
        '<div class="obar__text">' +
          /* The bar states a price with no noun unless this label is present. With
             the card opening on scroll rather than on load, a visitor can meet the
             bar having never seen the card, so the number needs what it buys. */
          '<p class="obar__line">' +
            (t.barLead ? '<span class="obar__lead">' + t.barLead + " </span>" : "") +
            '<strong>' + t.priceNow + "</strong>" +
            (t.priceNowNote ? " " + t.priceNowNote : "") +
            (cfg.offerEnds
              ? ' <span class="obar__when">· ' + t.until + " " + cfg.offerEndsLabel +
                (days !== null ? ' · <span class="obar__days">' + t.days.replace("{n}", days) + "</span>" : "") +
                (t.barExit ? ". " + t.barExit : "") + "</span>"
              : "") +
          "</p>" +
        "</div>" +
        '<div class="obar__actions">' +
          '<a class="obar__cta" href="' + href + '" target="_blank" rel="noopener">' + t.cta + "</a>" +
          '<button class="obar__more" type="button" aria-expanded="false" aria-controls="obar-panel">' +
            "<span>" + (t.moreDetails || "Més detalls") + "</span>" +
            '<svg viewBox="0 0 8 5" width="9" height="6" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M.8.9 4 4.1 7.2.9"/></svg>' +
          "</button>" +
          '<button class="obar__close" type="button" aria-label="' + t.close + '">' +
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>' +
          "</button>" +
        "</div>" +
      "</div>" +
      '<div class="obar__panel" id="obar-panel" hidden>' +
        '<div class="obar__inner">' +
          '<div class="obar__prices">' +
            '<div class="obar__row obar__row--was"><span>' + t.priceWasLabel + "</span><span>" + t.priceWas + "</span></div>" +
            '<div class="obar__row obar__row--now"><span>' + t.priceNowLabel + "</span><span>" + t.priceNow +
              (t.priceNowNote ? " " + t.priceNowNote : "") + "</span></div>" +
          "</div>" +
          '<ul class="obar__features">' + featuresHtml(t) + "</ul>" +
          '<p class="obar__foot">' + termsHtml(t, "obar__terms") + "</p>" +
        "</div>" +
      "</div>";
    return el;
  }

  function init() {
    var cfg = readConfig();
    if (!cfg || !cfg.copy) return;
    var t = cfg.copy;

    paidPromise().then(function (paid) {
      /* Bought: the site is theirs already, so neither the card nor the bar has
         anything to say. Nothing is appended and no timer is armed. */
      if (paid) return;
      mount(cfg, t);
    });
  }

  function mount(cfg, t) {
    /* ---- sticky bar ---- */
    var bar = buildBar(cfg, t);
    document.body.appendChild(bar);
    var barPanel = bar.querySelector(".obar__panel");
    var barMore = bar.querySelector(".obar__more");
    var barShown = false;

    function applyHeight(h, delta) {
      document.documentElement.style.setProperty("--offer-bar-h", h + "px");
      if (delta && window.scrollY > 0) window.scrollBy({ top: delta, behavior: "instant" });
    }

    function showBar() {
      if (barShown) return;
      barShown = true;
      bar.classList.add("is-shown");
      requestAnimationFrame(function () {
        document.body.classList.add("obar-on");
        applyHeight(bar.getBoundingClientRect().height, bar.getBoundingClientRect().height);
      });
    }

    function hideBar() {
      document.body.classList.remove("obar-on");
      document.documentElement.style.setProperty("--offer-bar-h", "0px");
      bar.remove();
    }

    barMore.addEventListener("click", function () {
      var before = bar.getBoundingClientRect().height;
      var open = bar.classList.toggle("is-open");
      barPanel.hidden = !open;
      barMore.setAttribute("aria-expanded", open ? "true" : "false");
      var after = bar.getBoundingClientRect().height;
      applyHeight(after, after - before);
    });
    bar.querySelector(".obar__close").addEventListener("click", function () {
      remember();
      hideBar();
    });
    window.addEventListener("resize", function () {
      if (!barShown) return;
      var prev = parseFloat(document.documentElement.style.getPropertyValue("--offer-bar-h")) || 0;
      var next = bar.getBoundingClientRect().height;
      applyHeight(next, next - prev);
    });

    /* Already closed in this session: the bar is the state, no card. */
    if (closed()) { showBar(); return; }

    /* ---- the card ---- */
    var card = buildCard(cfg, t);
    document.body.appendChild(card);
    card.style.display = "none";

    var more = card.querySelector(".om__more");
    var feats = card.querySelector(".om__features");
    if (more && feats) {
      more.addEventListener("click", function () {
        var open = feats.classList.toggle("is-open");
        more.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }

    var timer = null;
    var revealed = false;

    function reveal() {
      if (revealed) return;
      revealed = true;
      card.style.display = "";
      window.removeEventListener("scroll", onScroll, { passive: true });
      if (timer) { clearTimeout(timer); timer = null; }
    }

    function onScroll() {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      if (max <= 0) return;
      if (window.scrollY / max >= SCROLL_AT) reveal();
    }

    function closeCard() {
      remember();
      card.remove();
      showBar();
    }

    card.querySelector(".om__close").addEventListener("click", closeCard);
    /* The purchase is the decision: opening checkout also ends the card's turn. */
    card.querySelector(".om__cta").addEventListener("click", function () {
      remember();
      window.setTimeout(closeCard, 0);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && document.getElementById("sm-offer-card")) closeCard();
    });

    window.addEventListener("scroll", onScroll, { passive: true });
    timer = window.setTimeout(reveal, SHOW_AFTER_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

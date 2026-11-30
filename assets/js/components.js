/**
 * Shared UI components — vendored copy.
 *
 * Source of truth: yourdataweb/site-components (components.css, VERSION).
 * This file is copied into every site by scripts/sync-shared.mjs and pinned by
 * src/components.lock. Do not edit it here: a local edit will be overwritten and
 * defeats the point of sharing it.
 */
(function () {
  "use strict";

  /* Marks the document as scripted, so CSS can opt into hiding-then-revealing
     content that only the script knows how to reveal. */
  document.documentElement.classList.add("js");

  /* ---------- scroll reveal ----------
     Gated on the .js class set above: with scripts blocked the content is
     simply visible, instead of every .reveal block staying at opacity 0 and
     leaving the page blank. */
  var items = document.querySelectorAll(".reveal");
  if (items.length) {
    if ("IntersectionObserver" in window &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.classList.add("is-visible");
            io.unobserve(en.target);
          }
        });
      }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
      items.forEach(function (el) { io.observe(el); });
    } else {
      items.forEach(function (el) { el.classList.add("is-visible"); });
    }
  }

  /* ---------- mobile navigation ---------- */
  var toggle = document.querySelector(".nav-toggle");
  var nav = document.getElementById("site-nav");
  if (toggle && nav) {
    var setOpen = function (open) {
      nav.setAttribute("data-open", open ? "true" : "false");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    };
    toggle.addEventListener("click", function () {
      setOpen(nav.getAttribute("data-open") !== "true");
    });
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && nav.getAttribute("data-open") === "true") {
        setOpen(false);
        toggle.focus();
      }
    });
    document.addEventListener("click", function (e) {
      if (nav.getAttribute("data-open") !== "true") return;
      if (e.target.closest("#site-nav") || e.target.closest(".nav-toggle")) return;
      setOpen(false);
    });
  }

  /* ---------- sticky header shadow ---------- */
  var head = document.querySelector(".header, .site-header, .site-head, .bar");
  if (head) {
    var onScroll = function () {
      head.style.boxShadow =
        window.scrollY > 8 ? "0 6px 24px -20px rgba(0, 0, 0, .55)" : "none";
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  /* ---------- language menu ----------
     <details> opens on click and closes on a second click by itself, and it
     works without this script. Two things it does not do: close when the
     visitor clicks elsewhere on the page, and close on Escape with focus going
     back to the summary. Both are here, on the control only, so a page with
     several disclosures needs no other handling. */
  var langSwitch = document.querySelector("details.langs");
  if (langSwitch) {
    var summary = langSwitch.querySelector(".langs__toggle");
    var closeLang = function () {
      langSwitch.removeAttribute("open");
    };
    document.addEventListener("click", function (e) {
      if (langSwitch.hasAttribute("open") && !langSwitch.contains(e.target)) {
        closeLang();
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && langSwitch.hasAttribute("open")) {
        closeLang();
        if (summary) summary.focus();
      }
    });
  }

  /* ---------- cookie consent, map gate and analytics ----------
     One stored decision governs all three. Nothing is requested from Google
     before the visitor chooses. */
  var KEY = "cookie-consent-v1";
  var bar = document.getElementById("cookiebar");
  var shell = document.getElementById("map-shell");

  function stored() { try { return window.localStorage.getItem(KEY); } catch (e) { return null; } }
  function store(v) { try { window.localStorage.setItem(KEY, v); } catch (e) {} }

  function loadMap() {
    if (!shell || shell.getAttribute("data-map-loaded") === "true") return;
    var tpl = document.getElementById("map-template");
    if (!tpl) return;
    shell.appendChild(tpl.content.cloneNode(true));
    shell.setAttribute("data-map-loaded", "true");
  }

  /* The bar is shown on a delay so it does not cover the first paint. That timer must
     not resurrect it after the visitor has already answered: a fast click used to be
     followed by the pending timeout, and the notice reappeared over the page. */
  var barTimer = null;
  function showBar() {
    if (!bar) return;
    if (stored()) return;
    bar.setAttribute("data-visible", "true");
  }
  function cancelBar() { if (barTimer) { window.clearTimeout(barTimer); barTimer = null; } }
  function hideBar() { if (bar) bar.setAttribute("data-visible", "false"); }

  var choice = stored();
  if (!choice && bar) {
    barTimer = window.setTimeout(showBar, 1100);
  } else if (choice === "accepted") {
    loadMap();
  }

  if (bar) {
    bar.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-cookie]");
      if (!btn) return;
      var v = btn.getAttribute("data-cookie");
      store(v);
      cancelBar();
      hideBar();
      if (window.__analyticsConsent) window.__analyticsConsent(v === "accept");
      if (v === "accept") loadMap();
    });
  }

  var mapBtn = document.querySelector("[data-map-load]");
  if (mapBtn) {
    mapBtn.addEventListener("click", function () {
      store("accepted");
      cancelBar();
      hideBar();
      if (window.__analyticsConsent) window.__analyticsConsent(true);
      loadMap();
    });
  }

  var year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());
})();

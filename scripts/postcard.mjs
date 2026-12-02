#!/usr/bin/env node
/**
 * Postcard proof: A6 at 300 dpi = 1240 x 1748 px (105 x 148 mm).
 *
 * Top: a print of the finished website — the product, shown rather than described.
 * Bottom band: the same pitch the on-site offer card and sticky bar make, printed.
 *
 * The band is sized to its copy, not to a guessed fraction of the card.
 *
 * Copy is derived, not maintained twice. The band reads the locale's `offer`
 * dictionary — the object the site's build already emits into #sm-offer-config —
 * so the kicker, the value anchor and the price pair are the ones the visitor is
 * shown in the modal and the sticky bar. Rewriting those here would let the card
 * and the print drift, which is how a printed card ends up quoting a price the
 * site no longer shows.
 *
 * The band's surface is deliberately NOT the site's own dark colour. It used to be
 * `data.deep`, which is also the hero's colour, so the pitch read as more page
 * rather than as a separate artefact. It is now a warm tint derived from the site's
 * gold, which contrasts with both the cool paper of the light sections and the dark
 * hero, and prints with far less ink than a full-bleed dark block.
 *
 * Usage:
 *   node postcard.mjs                                  # Catalan, this site
 *   node postcard.mjs --site ../anticaitalia --lang es
 *   node postcard.mjs --headline "..." --price "..."   # override any derived line
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, normalize, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import puppeteer from "puppeteer";
import QRCode from "qrcode";

const HERE = dirname(fileURLToPath(import.meta.url));
/* The script lives in <site>/scripts/, so the site root is one level up. --site
   overrides it, which is how a whole batch is regenerated from one copy. */
const SELF_SITE = resolve(HERE, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const SITE = resolve(arg("site", SELF_SITE));
const LANG = arg("lang", "ca");
/* Default output is the site's own assets/photos/, so a regenerated postcard lands
   where the handover card already lives and rides the same deploy. */
const OUT = arg("out", join(SITE, "assets/photos"));
mkdirSync(OUT, { recursive: true });
mkdirSync(join(HERE, "tmp"), { recursive: true });

/* ---- geometry: A6 at 300 dpi ---- */
const MM_W = 105, MM_H = 148, DPI = 300;
const W = Math.floor((MM_W / 25.4) * DPI); // 1240
const H = Math.floor((MM_H / 25.4) * DPI); // 1748

const PAD_X = Math.round(W * 0.042);   // side padding inside the band
const PAD_TOP = Math.round(W * 0.038);
const PAD_BOTTOM = Math.round(W * 0.034);

/* A site with a different build shape can point at its own fact file with --data. */
const DATA_FILE = join(SITE, arg("data", "src/data.json"));
const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
const DOMAIN = data.siteDomain || "vilanovailageltru.info";
const SLUG = data.slug;
const URL = `https://${SLUG}.${DOMAIN}/`;
/* The business name is not printed: it is already legible in the site render above
   the band, and repeating it pushed the URL down for no gain. */

/* ---- copy: the offer dictionary is the source of truth ------------------- */

/* A site built before the offer panel existed has no dictionary to read. Rather
   than fail, fall back to the last hand-written band, so this script still
   regenerates an old site's card without editing it. */
const FALLBACK = {
  ca: {
    kicker: "Et trobaran abans de trucar",
    headline: "Feta a mida per al teu negoci, i ja és en línia.",
    priceWasLabel: "Fer-la des de zero",
    priceWas: "800 – 1.800 € + manteniment",
    priceNowLabel: "Amb nosaltres",
    priceNow: "120 € l'any + IVA",
    priceNote: "",
    priceEquiv: "",
    until: "",
  },
  es: {
    kicker: "Te encontrarán antes de llamar",
    headline: "Hecha a medida para tu negocio, y ya está en línea.",
    priceWasLabel: "Hacerla desde cero",
    priceWas: "800 – 1.800 € + mantenimiento",
    priceNowLabel: "Con nosotros",
    priceNow: "120 € al año + IVA",
    priceNote: "",
    priceEquiv: "",
    until: "",
  },
  en: {
    kicker: "They will find you before they call",
    headline: "Made to measure for your business, and already online.",
    priceWasLabel: "Built from scratch",
    priceWas: "€800 – 1,800 + maintenance",
    priceNowLabel: "With us",
    priceNow: "€120 a year + VAT",
    priceNote: "",
    priceEquiv: "",
    until: "",
  },
};

/* The headline is the one line the card must add. The modal opens over the site,
   so it can say "you only have to decide"; a card read on a doormat has to establish
   that there is a finished site at all before the decision means anything. Each
   locale therefore states the fact, then the modal's own title. */
const LIVE_HEAD = {
  ca: "Ja és en línia.",
  es: "Ya está en línea.",
  en: "It's online.",
};

/* The printed feature line is settled print copy, not the panel's list. The panel
   answers "what does 120 € include" next to a price the visitor is already
   considering; the card answers "what is this thing" for someone holding paper.
   Those are different questions, and the panel's five short lines turn into a wall
   of text at 20 px on a 105 mm card. Only the locale changes here. */
const PRINT_FEATURES = {
  ca: "Subdomini i hosting inclòs · En català, castellà i anglès · Dissenyat per a mòbil, tauleta i ordinador · Amb una selecció de les millors resenyes dels teus clients a Google",
  es: "Subdominio y hosting incluido · En catalán, castellano e inglés · Diseñado para móvil, tableta y ordenador · Con una selección de las mejores reseñas de tus clientes en Google",
  en: "Subdomain and hosting included · In Catalan, Spanish and English · Designed for mobile, tablet and desktop · With a selection of your customers' best Google reviews",
};

const SCAN = {
  ca: "Escaneja per veure-la",
  es: "Escanea para verla",
  en: "Scan to see it",
};

function loadOffer(lang) {
  const file = join(SITE, "src/i18n", `${lang}.json`);
  if (!existsSync(file)) return null;
  try {
    const d = JSON.parse(readFileSync(file, "utf8"));
    return d && d.offer ? d.offer : null;
  } catch (e) {
    return null;
  }
}

const offer = loadOffer(LANG) || loadOffer("ca");
const base = FALLBACK[LANG] || FALLBACK.ca;

/* offerEndsLabel is computed here the same way the site build computes it, so the
   printed date and the modal's date are the same string, not two formats of a date. */
const endsLabel = data.offerEnds
  ? new Date(data.offerEnds + "T12:00:00").toLocaleDateString(
      LANG === "en" ? "en-GB" : LANG === "ca" ? "ca-ES" : "es-ES",
      { day: "numeric", month: "long", year: "numeric" })
  : "";

const t = {
  kicker: offer ? offer.kicker : base.kicker,
  headline: offer ? `${LIVE_HEAD[LANG] || LIVE_HEAD.ca} ${offer.title}` : base.headline,
  priceWasLabel: offer ? offer.priceWasLabel : base.priceWasLabel,
  priceWas: offer ? offer.priceWas : base.priceWas,
  priceNowLabel: offer ? offer.priceNowLabel : base.priceNowLabel,
  price: offer ? offer.priceNow : base.priceNow,
  priceNote: offer ? (offer.priceNowNote || "") : base.priceNote,
  equiv: offer ? (offer.priceEquiv || "") : base.priceEquiv,
  /* A date, never a day count: "Queden 18 dies" is wrong the day after printing. */
  when: offer && offer.until && endsLabel ? `${offer.until} ${endsLabel}` : "",
  features: PRINT_FEATURES[LANG] || PRINT_FEATURES.ca,
  scan: SCAN[LANG] || SCAN.ca,
};

/* Every line is overridable, which is how a batch pulls one variant or a one-off
   card is printed without editing this file. An explicit --headline is used
   verbatim; --headline-live keeps the "already online" prefix and replaces only the
   second half. */
for (const k of Object.keys(t)) t[k] = arg(k, t[k]);
t.url = arg("url", URL);
t.features = arg("features", t.features || "");
if (arg("headline-live", "")) t.headline = `${LIVE_HEAD[LANG] || LIVE_HEAD.ca} ${arg("headline-live", "")}`;
if (arg("headline", "")) t.headline = arg("headline", t.headline);

/* ---- palette: the band is its own surface --------------------------------- */

const hex = (s) => {
  const v = String(s || "").replace("#", "");
  const f = v.length === 3 ? v.split("").map((c) => c + c).join("") : v.padEnd(6, "0").slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16));
};
const toHex = (rgb) => "#" + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
const mix = (a, b, weight) => toHex(hex(a).map((c, i) => c * (1 - weight) + hex(b)[i] * weight));
const relLum = (c) => {
  const [r, g, b] = hex(c).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [relLum(a), relLum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/* Text colours are chosen by measurement, not by eye: the same gold that works on a
   dark hero measures ~2.9:1 on cream. Each token walks toward black until it clears
   its target, and the move is logged so a site with an unusual palette shows up. */
function ensure(fg, bg, target, label) {
  let c = fg;
  for (let i = 0; i < 24 && contrast(c, bg) < target; i++) c = mix(c, "#000000", 0.06);
  if (contrast(fg, bg) < target) console.log(`  palette: ${label} ${fg} -> ${c} (${contrast(c, bg).toFixed(2)}:1)`);
  return c;
}

const INK = data.deep || "#0b2b38";
const GOLD = data.gold || "#d8a24a";
const PAPER = data.paper || "#f7f9fa";
const LIGHT = data.light || "#8fb6c4";
/* The band: the site's gold at low strength over a warm base. Not `data.deep`
   (the hero's colour, which made the pitch look like more page) and not the page
   paper (a cool near-white, which reads as the same surface). 24 % rather than 15 %
   because at 15 % the band measures 1.16:1 against the site's own #fafbfc section,
   which is a real separator on screen but the thinnest margin in the file on warm or
   uncoated stock. */
const BAND = mix(PAPER, GOLD, 0.24);
const TINT = mix(BAND, GOLD, 0.34);          // the "with us" row
const RULE = mix(BAND, INK, 0.16);           // hairlines and the QR frame
const CARD = mix(BAND, "#ffffff", 0.55);     // the price comparison panel

/* Inks are checked against EVERY surface they actually sit on, not just the band.
   The previous version validated each ink on the band alone, and shipped
   "l'any + IVA" at 4.29:1 because that suffix sits on the tinted offer row, which
   is darker than the band. Passing the list is what makes that class of miss
   impossible rather than fixed once. */
const ensureOn = (fg, surfaces, target, label) => {
  let c = fg;
  for (let i = 0; i < 30 && surfaces.some((s) => contrast(c, s) < target); i++) c = mix(c, "#000000", 0.05);
  const worst = Math.min(...surfaces.map((s) => contrast(c, s)));
  if (contrast(fg, surfaces[0]) < target || worst < target) {
    console.log(`  palette: ${label} ${fg} -> ${c} (worst ${worst.toFixed(2)}:1)`);
  }
  return c;
};

const ACCENT = ensureOn(mix(GOLD, "#000000", 0.42), [BAND, CARD, TINT], 5.0, "accent");
const MUTED = ensureOn(mix(INK, PAPER, 0.22), [BAND, CARD, TINT], 5.0, "secondary");
const STRIKE = ensureOn(mix(INK, PAPER, 0.22), [CARD], 5.0, "struck value");
const HEAD_INK = ensureOn(INK, [BAND], 10, "headline");

/* Every site ships the same two woff2 subsets; if one is missing, fall back to the
   workspace copy rather than rendering the band in a fallback face. */
const fontPath = (f) => {
  const own = join(SITE, "assets/fonts", f);
  return existsSync(own) ? own : join("/home/davidoc/.openclaw/workspace", "assets/fonts", f);
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const px = (n) => Math.round(n * (W / 1240));
const urlLine = URL;

/* ---- serve the built site: the capture must be the real page ---- */
const LOCALES_FILE = join(SITE, "src/locales.json");
const LANGS = existsSync(LOCALES_FILE)
  ? JSON.parse(readFileSync(LOCALES_FILE, "utf8"))
  : [{ code: "ca", dir: "", default: true }];
const DEFAULT_CODE = (LANGS.find((l) => l.default) || LANGS[0]).code;
const dir = LANG === DEFAULT_CODE ? "" : (existsSync(join(SITE, LANG, "index.html")) ? LANG + "/" : "");
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg",
  ".webmanifest": "application/manifest+json", ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
};
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p.endsWith("/")) p += "index.html";
  const file = normalize(join(SITE, p));
  if (!file.startsWith(SITE) || !existsSync(file)) { res.writeHead(404); res.end("404"); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/${dir}`;

/* ---- the band ---- */
const bandCss = `
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased;background:${BAND}}
  .kicker{font-size:${px(25)}px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${ACCENT};margin-bottom:${px(12)}px}
  .headline{font-family:Fraunces,Georgia,serif;font-size:${px(45)}px;line-height:1.14;letter-spacing:-.018em;color:${HEAD_INK};font-weight:600;margin-bottom:${px(20)}px}
  .row{display:flex;align-items:flex-end;gap:${px(30)}px}
  .left{flex:1 1 auto;min-width:0}

  /* The same two-row comparison the card and the bar's expander show. On paper it
     does the job the modal does on screen: 120 € alone reads as a cost, next to
     1.800 € it reads as a rounding error. */
  .cmp{border:${px(2)}px solid ${RULE};border-radius:${px(10)}px;overflow:hidden;margin-bottom:${px(12)}px;background:${CARD}}
  .cmp__row{display:flex;align-items:baseline;justify-content:space-between;gap:${px(18)}px;padding:${px(10)}px ${px(16)}px}
  .cmp__row + .cmp__row{border-top:${px(2)}px solid ${RULE}}
  .cmp__row span:first-child{font-size:${px(18)}px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${MUTED}}
  .cmp__row--was span:last-child{font-size:${px(24)}px;font-weight:500;color:${STRIKE};text-decoration:line-through;text-decoration-thickness:${px(2)}px;text-decoration-color:${STRIKE}}
  .cmp__row--now{background:${TINT}}
  .cmp__row--now span:first-child{color:${ACCENT}}
  .cmp__row--now .amt{font-size:${px(34)}px;font-weight:700;letter-spacing:-.012em;color:${INK}}
  .cmp__row--now .per{font-size:${px(20)}px;font-weight:600;color:${HEAD_INK};margin-left:${px(8)}px}

  .equiv{font-size:${px(21)}px;color:${MUTED};margin-bottom:${px(11)}px}
  .when{display:inline-flex;align-items:center;gap:${px(10)}px;border:${px(2)}px solid ${ACCENT};border-radius:${px(999)}px;padding:${px(7)}px ${px(17)}px;font-size:${px(21)}px;font-weight:700;color:${ACCENT};line-height:1.2;margin-bottom:${px(12)}px}
  .when svg{width:${px(19)}px;height:${px(19)}px;flex:none}
  .features{font-size:${px(19)}px;line-height:1.42;color:${MUTED};letter-spacing:.005em;margin-bottom:${px(16)}px;max-width:${px(790)}px}
  .url{font-size:${px(t.urlSize || 25)}px;font-weight:700;color:${HEAD_INK};line-height:1.3;white-space:nowrap;letter-spacing:-.012em}

  .qr-wrap{flex:none;text-align:center}
  .qr{background:#fff;border:${px(2)}px solid ${RULE};border-radius:${px(10)}px;padding:${px(11)}px;display:inline-block}
  .qr img{display:block;width:${px(214)}px;height:${px(214)}px;image-rendering:pixelated}
  .qr-hint{font-size:${px(17)}px;color:${MUTED};margin-top:${px(8)}px;letter-spacing:.02em}
`;

const clockIcon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 1.8"/></svg>';

const bandBody = (qr) => `
  <div class="kicker">${esc(t.kicker)}</div>
  <div class="headline">${esc(t.headline)}</div>
  <div class="row">
    <div class="left">
      <div class="cmp">
        <div class="cmp__row cmp__row--was"><span>${esc(t.priceWasLabel)}</span><span>${esc(t.priceWas)}</span></div>
        <div class="cmp__row cmp__row--now"><span>${esc(t.priceNowLabel)}</span><span><span class="amt">${esc(t.price)}</span>${
          t.priceNote ? `<span class="per">${esc(t.priceNote)}</span>` : ""}</span></div>
      </div>
      ${t.equiv ? `<div class="equiv">${esc(t.equiv)}</div>` : ""}
      ${t.when ? `<div class="when">${clockIcon}<span>${esc(t.when)}</span></div>` : ""}
      ${t.features ? `<div class="features">${esc(t.features)}</div>` : ""}
      <div class="url">${esc(urlLine)}</div>
    </div>
    <div class="qr-wrap">
      <div class="qr"><img src="${qr}" alt=""></div>
      <div class="qr-hint">${esc(t.scan)}</div>
    </div>
  </div>`;

const fonts = `
  @font-face{font-family:Fraunces;src:url("file://${fontPath("fraunces-latin.woff2")}") format("woff2");font-weight:400 700}
  @font-face{font-family:Inter;src:url("file://${fontPath("inter-latin.woff2")}") format("woff2");font-weight:400 600}`;

const browser = await puppeteer.launch({ args: ["--no-sandbox", "--font-render-hinting=none"] });

/* ---- pass 1: measure the band's natural height ---- */
const qrDataUrl = await QRCode.toDataURL(URL, {
  errorCorrectionLevel: "M", margin: 4, width: 640,
  color: { dark: "#141414", light: "#ffffff" },
});

const bandPage = await browser.newPage();
await bandPage.setViewport({ width: W - 2 * PAD_X, height: 600, deviceScaleFactor: 1 });
await bandPage.setContent(
  `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${fonts}${bandCss}</style></head><body>${bandBody(qrDataUrl)}</body></html>`,
  { waitUntil: "load" }
);
await bandPage.evaluate(() => document.fonts.ready);

const measured = await bandPage.evaluate(() => {
  const blocks = {};
  document.querySelectorAll(".kicker,.headline,.cmp,.equiv,.when,.features,.url,.qr").forEach((el) => {
    const r = el.getBoundingClientRect();
    blocks[el.className.split(" ")[0]] = { w: Math.round(r.width), h: Math.round(r.height) };
    if (el.scrollWidth > el.clientWidth + 1) (blocks.overflow ||= []).push(el.className.split(" ")[0]);
  });
  return { content: Math.ceil(document.body.getBoundingClientRect().height), blocks };
});
console.log("band content:", JSON.stringify(measured));

const BAND_PX = measured.content + PAD_TOP + PAD_BOTTOM;
const SHOT_H = H - BAND_PX;
if (SHOT_H < H * 0.45) {
  console.error(`✗ the pitch band needs ${BAND_PX}px, leaving only ${SHOT_H}px for the website print. Shorten the copy.`);
  process.exitCode = 1;
}

/* ---- pass 2: capture the page top at the remaining height ---- */
const SHOT_W = 1200;
const shotPage = await browser.newPage();
await shotPage.setViewport({ width: SHOT_W, height: Math.round(SHOT_H / (W / SHOT_W)), deviceScaleFactor: (W / SHOT_W) });
/* Two things must be true before the first paint, not after it:
   - the requested locale is the one captured. The site routes on
     localStorage["site-lang"] with a synchronous inline script, so setting it after
     navigation is too late and the card prints the browser's language instead.
   - no offer surface is in the shot. The card appears after 5 s and the bar can
     already be mounted, so a capture that merely waits prints the pitch inside the
     print — the modal photographed on the postcard. */
await shotPage.evaluateOnNewDocument((lang) => {
  try { localStorage.setItem("site-lang", lang); } catch (e) { /* private mode */ }
  try { sessionStorage.setItem("sm-offer-closed-v3", "1"); } catch (e) { /* private mode */ }
}, LANG);
await shotPage.goto(BASE, { waitUntil: "networkidle2" });
await shotPage.evaluate(() => {
  document.querySelectorAll(".reveal").forEach((e) => e.classList.add("is-visible"));
  document.querySelectorAll("#cookiebar, .cookiebar").forEach((e) => { e.style.display = "none"; });
  document.querySelectorAll("#sm-offer-card, #sm-offer-bar").forEach((e) => e.remove());
});
await new Promise((r) => setTimeout(r, 700));

const layout = await shotPage.evaluate(() => {
  const shown = (el) => el && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
  const toggle = document.querySelector(".nav-toggle");
  const nav = document.querySelector(".primary-nav, .nav, .site-nav");
  /* A missing stylesheet still renders HTML: the language flags, which are inline
     SVGs with only a viewBox, blow up to full width and paint a flag stripe across
     the card. Assert the CSS actually applied before capturing. */
  const wrap = document.querySelector(".wrap");
  const wrapPad = wrap ? parseFloat(getComputedStyle(wrap).paddingLeft) || 0 : 0;
  const flag = document.querySelector(".langs__flag");
  const flagW = flag ? Math.round(flag.getBoundingClientRect().width) : 0;
  return {
    toggleShown: shown(toggle), navShown: shown(nav),
    lang: document.documentElement.lang,
    offers: document.querySelectorAll(".om, .obar").length,
    h1: (document.querySelector("h1") || {}).textContent,
    wrapPad: Math.round(wrapPad), flagW,
  };
});
if (layout.toggleShown && !layout.navShown) {
  console.error(`✗ at ${SHOT_W}px the capture shows the mobile layout (hamburger). Raise SHOT_W.`);
  process.exitCode = 1;
}
if (layout.wrapPad < 8 || layout.flagW > 40) {
  console.error(
    `✗ the captured page is unstyled (wrap padding ${layout.wrapPad}px, flag ${layout.flagW}px). ` +
    `The stylesheet did not load — check the served path for this locale.`
  );
  process.exitCode = 1;
}
if (layout.offers) {
  console.error(`✗ the offer panel is in the print (${layout.offers} surface(s) mounted). The card must not appear on the card.`);
  process.exitCode = 1;
}
if (!String(layout.lang).toLowerCase().startsWith(LANG)) {
  console.error(`✗ captured ${layout.lang}, asked for ${LANG} — the language router won the navigation.`);
  process.exitCode = 1;
}

const shot = await shotPage.screenshot({
  encoding: "base64",
  clip: { x: 0, y: 0, width: SHOT_W, height: Math.round(SHOT_H / (W / SHOT_W)) },
});

/* ---- pass 3: compose the card ---- */
const cardPage = await browser.newPage();
await cardPage.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
await cardPage.setContent(
  `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${fonts}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:${W}px;height:${H}px;background:${BAND};font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased}
  .card{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:${BAND}}
  .shot-wrap{position:absolute;top:0;left:0;width:${W}px;height:${SHOT_H}px;overflow:hidden;background:${PAPER}}
  .shot-wrap img{width:100%;display:block}
  /* Two-tone seam, paper above / ink below. A tint alone cannot separate the band
     from a screenshot whose bottom edge lands on a near-white section, and the
     screenshot's crop is not predictable per site. Each stroke separates from the
     thing it touches, so the boundary reads at any crop. */
  .shot-edge{position:absolute;left:0;right:0;top:${SHOT_H - px(4)}px;height:${px(4)}px;background:${PAPER}}
  .shot-edge-b{position:absolute;left:0;right:0;top:${SHOT_H}px;height:${px(4)}px;background:${INK}}
  .band{position:absolute;left:0;right:0;bottom:0;height:${BAND_PX}px;background:${BAND};padding:${PAD_TOP}px ${PAD_X}px ${PAD_BOTTOM}px}
  ${bandCss}
  </style></head><body>
  <div class="card">
    <div class="shot-wrap"><img src="data:image/png;base64,${shot}" alt=""></div>
    <div class="shot-edge"></div>
    <div class="shot-edge-b"></div>
    <div class="band">${bandBody(qrDataUrl)}</div>
  </div>
  </body></html>`,
  { waitUntil: "load" }
);
await cardPage.evaluate(() => document.fonts.ready);

/* The printed URL is one line, because a printed address broken across lines gets
   typed wrong. A long code name (up to 63 characters here) overflows the column, and
   the layout gate rejects the card. Rather than wrap it — worse to read and worse to
   type — shrink the type until it fits, to a floor that is still legible on paper
   (16 px at 300 dpi is about 1.4 mm). Measured in the composed card, not the measuring
   pass, because the column here is narrowed by the QR and is the real constraint. */
const urlFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".url");
  if (!el) return { size: 25, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > 16 && el.scrollWidth > el.clientWidth + 1) {
    size -= 0.5;
    el.style.fontSize = size + "px";
  }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (urlFit.size < urlFit.start) {
  console.log(`  url: ${t.url.length} chars -> ${urlFit.size}px (from ${urlFit.start}px)`);
}
if (!urlFit.fits) {
  console.error(`✗ the URL still overflows at 16px (${t.url.length} characters). Shorten the code name.`);
  process.exitCode = 1;
}
await new Promise((r) => setTimeout(r, 400));

/* ---- verify placement before saving ---- */
const fit = await cardPage.evaluate(() => {
  const band = document.querySelector(".band");
  const bb = band.getBoundingClientRect();
  const out = {
    clipped: [],
    /* the last visible element must sit near the band's bottom padding, or the card
       has a dead strip under the price that the eye reads as an error */
    slackBottom: Math.round(bb.bottom - band.lastElementChild.getBoundingClientRect().bottom),
  };
  document.querySelectorAll(".kicker,.headline,.cmp,.equiv,.when,.features,.url,.qr,.qr-hint").forEach((el) => {
    const r = el.getBoundingClientRect();
    const key = el.className.split(" ")[0];
    if (r.right > window.innerWidth + 1) out.clipped.push(key + ":right");
    if (r.bottom > bb.bottom + 1) out.clipped.push(key + ":below");
    if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(key + ":scroll");
  });
  return out;
});

const slackLimit = PAD_BOTTOM + px(6);
console.log("card fit:", JSON.stringify(fit));
if (fit.clipped.length) {
  console.error(`✗ clipped: ${[...new Set(fit.clipped)].join(", ")}`);
  process.exitCode = 1;
}
if (fit.slackBottom > slackLimit) {
  console.error(`✗ dead strip of ${fit.slackBottom}px under the copy (limit ${slackLimit})`);
  process.exitCode = 1;
}
if (process.exitCode) {
  await browser.close(); server.close();
  throw new Error("postcard layout failed");
}

const png = await cardPage.screenshot({ type: "png" });
await browser.close();
server.close();

/* ---- write 300 dpi into the PNG ---- */
function stripPhys(buf, chunks) {
  const phys = chunks.find((c) => c.type === "pHYs");
  return phys ? Buffer.concat([buf.slice(0, phys.start), buf.slice(phys.start + phys.total)]) : buf;
}
function setDpiPng(buf, dpi) {
  const chunks = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    chunks.push({ type, start: off, total: 12 + len });
    off += 12 + len;
    if (type === "IEND") break;
  }
  const ppm = Math.round(dpi / 0.0254);
  const d = Buffer.alloc(9);
  d.writeUInt32BE(ppm, 0); d.writeUInt32BE(ppm, 4); d.writeUInt8(1, 8);
  const crc = zlib.crc32(Buffer.concat([Buffer.from("pHYs", "ascii"), d]));
  const chunk = Buffer.alloc(12 + d.length);
  chunk.writeUInt32BE(d.length, 0);
  chunk.write("pHYs", 4, "ascii");
  d.copy(chunk, 8);
  chunk.writeUInt32BE(crc >>> 0, 8 + d.length);
  const ihdr = chunks.find((c) => c.type === "IHDR");
  const base2 = stripPhys(buf, chunks);
  return Buffer.concat([base2.slice(0, ihdr.start + ihdr.total), chunk, base2.slice(ihdr.start + ihdr.total)]);
}

const SUFFIX = arg("suffix", "");
const NAME = arg("name", `postcard-${LANG}${SUFFIX ? "-" + SUFFIX : ""}`);
const outPath = join(OUT, `${NAME}.png`);
writeFileSync(outPath, setDpiPng(png, DPI));
console.log(`✓ ${outPath}`);
console.log(`  ${W}x${H} px = ${MM_W}x${MM_H} mm at ${DPI} dpi — ${Math.round(png.length / 1024)} kB`);
console.log(`  website print: ${SHOT_H}px · pitch band: ${BAND_PX}px · slack under copy: ${fit.slackBottom}px`);
console.log(`  band ${BAND} · accent ${ACCENT} · muted ${MUTED} · strike ${STRIKE}`);
console.log(`  URL: ${URL}`);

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
const PAD_TOP = Math.round(W * 0.030);
const PAD_BOTTOM = Math.round(W * 0.028);

/* A site with a different build shape can point at its own fact file with --data. */
const DATA_FILE = join(SITE, arg("data", "src/data.json"));
const data = JSON.parse(readFileSync(DATA_FILE, "utf8"));

/* A few older sites carry a second fact file, src/place.json, and the two can
   disagree: cafeteria-zoe has offerEnds only in place.json, so reading data.json
   alone silently dropped its deadline and printed a card with no red block.
   Fill any field the primary file lacks from the other, never overwriting. */
for (const alt of ["src/place.json", "src/data.json"]) {
  const f = join(SITE, alt);
  if (!existsSync(f) || f === DATA_FILE) continue;
  try {
    const other = JSON.parse(readFileSync(f, "utf8"));
    const node = other.place && typeof other.place === "object" ? { ...other, ...other.place } : other;
    for (const k of Object.keys(node)) {
      if (data[k] === undefined || data[k] === null || data[k] === "") data[k] = node[k];
    }
  } catch (e) { /* a malformed alt file must not break the card */ }
}
const DOMAIN = data.siteDomain || "vilanovailageltru.info";
/* The address printed under the QR. `codeNameReadable` is the dashed, human
   spelling the site is served from; `slug` is the alphanumeric identity used by
   the repo, the workflow and the registry. A card must print the former, or the
   QR points at a host that does not answer. */
const SLUG = data.codeNameReadable || data.slug;
let URL = `https://${SLUG}.${DOMAIN}/`;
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

/* "Fet per" stays in the card's own language. */
const BYLINE = {
  ca: 'Fet per <b>Data Rellie</b> · <span class="byline__url">https://www.vilanovailageltru.info</span>',
  es: 'Hecho por <b>Data Rellie</b> · <span class="byline__url">https://www.vilanovailageltru.info</span>',
  en: 'Made by <b>Data Rellie</b> · <span class="byline__url">https://www.vilanovailageltru.info</span>',
};

/* The one-line from-scratch figure. Kept here rather than in the i18n dictionary
   because the website's offer panel still shows the range; only the print rounds. */
const PRINT_WAS = {
  ca: "1.000 € + manteniment",
  es: "1.000 € + mantenimiento",
  en: "€1,000 + maintenance",
};

const SCAN = {
  ca: "Escaneja per veure-la",
  es: "Escanea para verla",
  en: "Scan to see it",
};

/* The price the card states without the offer: the yearly figure, which does not
   expire and does not need a deadline. The monthly restatement is retired and must
   not come back on any surface. */
const PRICE_LABEL = {
  ca: "Preu",
  es: "Precio",
  en: "Price",
};
const PRICE = {
  ca: "120 € l'any + IVA",
  es: "120 € al año + IVA",
  en: "€120 a year + VAT",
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
  /* The printed comparison is one round number, not the on-site range: "800 – 1.800 €
     + manteniment" cannot sit on one line at a size worth printing. The card states
     the figure a reader recognises, and the panel keeps the range for the site. */
  priceWas: PRINT_WAS[LANG] || PRINT_WAS.ca,
  priceNowLabel: offer ? offer.priceNowLabel : base.priceNowLabel,
  price: offer ? offer.priceNow : base.priceNow,
  priceNote: offer ? (offer.priceNowNote || "") : base.priceNote,
  equiv: offer ? (offer.priceEquiv || "") : base.priceEquiv,
  /* A date, never a day count: "Queden 18 dies" is wrong the day after printing. */
  when: offer && offer.until && endsLabel ? `${offer.until} ${endsLabel}` : "",
  features: "",
  scan: SCAN[LANG] || SCAN.ca,
  /* The URL under the QR, so a stranger can see where the code points before
     deciding to scan it. A bare QR on a card from an unknown business reads as
     bait; the address in clear next to it answers that before it is asked. */
  qrUrl: `https://${SLUG}.${DOMAIN}/`,
  /* Who made the site. Small, at the foot of the band, with the mark. */
  byline: "",
};

/* Every line is overridable, which is how a batch pulls one variant or a one-off
   card is printed without editing this file. An explicit --headline is used
   verbatim; --headline-live keeps the "already online" prefix and replaces only the
   second half. */
for (const k of Object.keys(t)) t[k] = arg(k, t[k]);
t.url = arg("url", URL);
/* A one-off can override the printed address (and the QR that encodes it). */
if (arg("url", "")) { URL = arg("url", ""); t.qrUrl = URL; t.url = URL; }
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
/* The deadline block's red. A pure #d00 reads as an error state; this is darker
   so white type clears 4.5:1 and it still prints without flooding the sheet. */
const URGENT = "#b3261e";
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
/* One multiplier for the band's type, so "as large as possible" is found by search
   rather than by editing a dozen values by hand. */
const TYPE = Number(arg("type-scale", "1.26"));
const T = (n) => Math.round(px(n) * TYPE);

const bandCss = `
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased;background:${BAND}}

  /* Print sizes, not screen sizes. At A6 the card is held at arm's length, so the
     floor for body text is ~7 pt (about 30 px here). The previous band ran 4-5 pt
     for the feature line and the QR caption, which measured as unreadable on paper. */
  .kicker{font-size:${T(33)}px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${ACCENT};margin-bottom:${px(26)}px;white-space:nowrap}
  .headline{font-family:Fraunces,Georgia,serif;font-size:${T(58)}px;line-height:1.1;letter-spacing:-.02em;color:${HEAD_INK};font-weight:600;margin-bottom:${px(19)}px;white-space:nowrap}

  /* One price line. The struck-through "from scratch" figure and the countdown
     pill are gone: both belong to the on-site offer, and a printed deadline keeps
     promising a window that has already closed by the time the card is read. */
  /* The two-row comparison the panel shows, on paper: 120 € alone reads as a cost,
     next to the from-scratch figure it reads as a rounding error. */
  .cmp{width:100%;border:${px(2)}px solid ${RULE};border-radius:${px(10)}px;overflow:hidden;margin-bottom:${px(14)}px;background:${CARD}}
  .cmp__row{display:flex;align-items:baseline;justify-content:space-between;gap:${px(14)}px;padding:${px(12)}px ${px(24)}px}
  .cmp__row + .cmp__row{border-top:${px(2)}px solid ${RULE}}
  .cmp__row > span:first-child{font-size:${T(27)}px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap;flex:none}
  .cmp__row--was > span:last-child{font-size:${T(28)}px;font-weight:500;color:${STRIKE};text-decoration:line-through;text-decoration-thickness:${px(2)}px;text-decoration-color:${STRIKE};white-space:nowrap}
  .cmp__row--now{background:${TINT}}
  .cmp__row--now span:first-child{color:${ACCENT}}
  .cmp__row--now .amt{font-size:${T(48)}px;font-weight:700;letter-spacing:-.012em;color:${INK}}
  .cmp__row--now .per{font-size:${T(26)}px;font-weight:600;color:${MUTED};margin-left:${px(8)}px}

  .equiv{font-size:${T(24)}px;color:${MUTED};margin-bottom:${px(12)}px}
  /* The deadline is the one line that has to be noticed, so it carries the only
     saturated colour on the card. White on the brand red clears 4.5:1; the border is
     dropped because a filled block already has an edge. */
  .when{display:inline-flex;align-items:center;gap:${px(11)}px;background:${URGENT};border:0;border-radius:${px(8)}px;padding:${px(10)}px ${px(18)}px;font-size:${T(29)}px;font-weight:700;color:#fff;line-height:1.2;margin-bottom:${px(16)}px;white-space:nowrap}
  .when svg{width:${px(22)}px;height:${px(22)}px;flex:none;color:#fff}

  /* The three zones. band__mid takes the leftover height and centres its content,
     which is what puts the price box exactly between the headline and the maker line
     instead of stacked under the headline with a void beneath. */
  .band__head{flex:none}
  .band__mid{flex:1 1 auto;display:flex;align-items:center;justify-content:space-between;gap:${px(22)}px;min-height:0;padding:${px(14)}px 0 0}
  .band__mid-left{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:stretch;justify-content:center}
  .band__foot{flex:none;display:flex;flex-direction:column;align-items:stretch;gap:${px(12)}px;margin-top:${px(2)}px}
  .qr-caption{display:flex;flex-direction:column;align-items:flex-end;text-align:right}
  .byline-row{display:flex;align-items:center;justify-content:flex-end}

  .row{display:flex;align-items:flex-end;gap:${px(34)}px}
  .left{flex:1 1 auto;min-width:0}
  .url{font-size:${px(t.urlSize || 32)}px;font-weight:700;color:${HEAD_INK};line-height:1.3;white-space:nowrap;letter-spacing:-.012em;margin-bottom:${px(16)}px}

  /* The maker line, under the URL: the mark plus who runs the site. */
  .byline{display:flex;align-items:center;gap:${px(13)}px;font-size:${T(23)}px;color:${MUTED};line-height:1.25;white-space:nowrap}
  .byline__mark{width:${px(34)}px;height:${px(34)}px;flex:none;display:inline-block;vertical-align:-${px(8)}px;margin:0 ${px(4)}px}
  .byline b{color:${HEAD_INK};font-weight:700}
  .byline__url{color:${HEAD_INK};font-weight:600}

  .qr-wrap{flex:none;text-align:right;width:${px(334)}px}
  .qr{background:#fff;border:${px(2)}px solid ${RULE};border-radius:${px(10)}px;padding:${px(11)}px;display:inline-block;margin-left:auto;margin-right:0}
  .qr img{display:block;width:${px(300)}px;height:${px(300)}px;image-rendering:pixelated}
  /* The address the code points to, printed under it. A stranger will not scan a
     QR from a business they have never heard of; showing the destination first
     removes the reason to hesitate. */
  /* The address sits tight under the code it belongs to, right-aligned with it:
     a link printed across the band from the QR reads as unrelated to it. */
  /* The address hangs left of the code's right edge, on one line: it is the code's
     destination, and wrapping it defeats the point of printing it. */
  /* One line where it fits, two where it does not: overflow-wrap lets a 70-char host
     wrap rather than overflow invisibly past the card edge. */
  .qr-url{font-size:${T(24)}px;color:${HEAD_INK};font-weight:700;line-height:1.22;letter-spacing:-.012em;text-align:right;overflow-wrap:anywhere;max-width:100%;margin-top:${px(2)}px}
  .qr-hint{font-size:${T(23)}px;color:${MUTED};margin-top:${px(-26)}px;letter-spacing:.01em;font-weight:600;text-align:right}
`;

const clockIcon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 1.8"/></svg>';

/* The maker line: the mark, "Data Rellie", and the link to the catalogue, so the
   recipient can see who is behind the card and that the same people run a public
   list of live sites. The logo is inlined as a data URI: the composed card is a
   setContent() document with no base URL, so a relative path would 404 there. */
const LOGO_PATH = join(SITE, "assets/img/datarellie-logo.png");
const LOGO_URI = existsSync(LOGO_PATH)
  ? `data:image/png;base64,${readFileSync(LOGO_PATH).toString("base64")}`
  : "";
const bylineText = BYLINE[LANG] || BYLINE.ca;
/* "Fet per [mark] Data Rellie": the mark goes where the user put it, between the
   verb and the name, so the credit reads as one phrase rather than a logo badge
   followed by a caption. */
const bylineWithMark = bylineText.replace("<b>Data Rellie</b>",
  `<img class="byline__mark" src="${LOGO_URI}" alt=""><b>Data Rellie</b>`);
t.byline = LOGO_URI
  ? `<div class="byline"><span>${bylineWithMark}</span></div>`
  : `<div class="byline"><span>${bylineText}</span></div>`;

/* Three zones, so the pitch can be centred in the gap it is meant to fill:
     head   the kicker and headline, hugging the top
     middle the price comparison and the deadline, vertically centred in the space
            between the headline and the footer — the block the reader's eye lands on
     foot   the maker line and the QR, pinned to the bottom
   Before this the price box sat directly under the headline and the whole band was
   bottom-heavy, with a void between the box and the footer. */
/* The address is printed whole on one line. Breaking it anywhere — at the dot after
   the scheme, or worse mid-word — makes the host read wrong, and this line exists to
   reassure the reader about where the code goes. */
const qrUrlHtml = esc(t.qrUrl);

const bandBody = (qr) => `
  <div class="band__head">
    <div class="kicker">${esc(t.kicker)}</div>
    <div class="headline">${esc(t.headline)}</div>
  </div>
  <div class="band__mid">
    <div class="band__mid-left">
    <div class="cmp">
      <div class="cmp__row cmp__row--was"><span>${esc(t.priceWasLabel)}</span><span>${esc(t.priceWas)}</span></div>
      <div class="cmp__row cmp__row--now"><span>${esc(t.priceNowLabel)}</span><span><span class="amt">${esc(t.price)}</span>${
        t.priceNote ? `<span class="per">${esc(t.priceNote)}</span>` : ""}</span></div>
    </div>
    ${t.equiv ? `<div class="equiv">${esc(t.equiv)}</div>` : ""}
    ${t.when ? `<div class="when">${clockIcon}<span>${esc(t.when)}</span></div>` : ""}
    </div>
    <div class="qr-wrap">
      <div class="qr"><img src="${qr}" alt=""></div>
    </div>
  </div>
  <div class="band__foot">
    <div class="qr-caption">
      <div class="qr-hint">${esc(t.scan)}</div>
      <div class="qr-url">${qrUrlHtml}</div>
    </div>
    <div class="byline-row">${t.byline}</div>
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
  document.querySelectorAll(".kicker,.headline,.cmp,.equiv,.when,.url,.byline,.qr,.qr-url,.qr-hint").forEach((el) => {
    const r = el.getBoundingClientRect();
    blocks[el.className.split(" ")[0]] = { w: Math.round(r.width), h: Math.round(r.height) };
    if (el.scrollWidth > el.clientWidth + 1) (blocks.overflow ||= []).push(el.className.split(" ")[0]);
  });
  return { content: Math.ceil(document.body.getBoundingClientRect().height), blocks };
});
console.log("band content:", JSON.stringify(measured));

/* The band gets a little more than its content needs, and the surplus goes to the
   middle zone so the price box can sit centred between the headline and the maker
   line. Sized to exactly its content, `justify-content:center` has no space to
   distribute and the box simply stacks under the headline. */
const BAND_SLACK = Math.round(H * 0.055);
const BAND_LIMIT = Math.round(H * 0.5);          // never more than half the card
const BAND_PX = measured.content + Math.round(PAD_TOP * 0.62) + PAD_BOTTOM + BAND_SLACK;
if (BAND_PX > BAND_LIMIT) {
  console.error(`✗ band ${BAND_PX}px exceeds half the card (${BAND_LIMIT}px) at type-scale ${TYPE}. Lower the scale.`);
  await bandPage.close();
  process.exitCode = 1;
  throw new Error("band too tall");
}
const SHOT_H = H - BAND_PX;
if (SHOT_H < H - BAND_LIMIT) {
  console.error(`✗ the pitch band needs ${BAND_PX}px, leaving only ${SHOT_H}px for the website print. Shorten the copy.`);
  process.exitCode = 1;
}

/* ---- pass 2: capture the page top at the remaining height ---- */
/* Mobile capture. The site at 1200 px prints its body copy at about 3.5 pt on A6,
   which measured as unreadable on paper, so the print now shows the phone layout:
   390 px CSS wide (a current iPhone), which is what the reader will actually open.
   The phone layout also stacks the hero, the info strip and the first section, so
   the crop shows more of the real page in the same vertical space.

   Because 390 px is below the 860 px breakpoint, the header correctly shows the
   hamburger and the language pills must still fit — the checks below assert the
   capture is the styled mobile layout, not an unstyled page. */
const SHOT_CSS = 640;
const SCALE = W / SHOT_CSS;
const shotPage = await browser.newPage();
await shotPage.setViewport({ width: SHOT_CSS, height: Math.round(SHOT_H / SCALE), deviceScaleFactor: SCALE });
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
});
await new Promise((r) => setTimeout(r, 700));
/* Remove the offer surface *after* the settle wait, not before it. When the offer is
   already dismissed the panel mounts its bar on a timer, so a cleanup that ran only
   on load left the bar to appear afterwards and print itself on the card. */
await shotPage.evaluate(() => {
  document.querySelectorAll("#sm-offer-card, #sm-offer-bar, .om, .obar").forEach((e) => e.remove());
  document.body.classList.remove("obar-on");
});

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
    hOverflow: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
  };
});
if (!layout.toggleShown || layout.navShown) {
  console.error(`✗ at ${SHOT_CSS}px the capture is not the expected mobile layout (hamburger closed).`);
  process.exitCode = 1;
}
if (layout.wrapPad < 8 || layout.flagW > 40) {
  console.error(
    `✗ the captured page is unstyled (wrap padding ${layout.wrapPad}px, flag ${layout.flagW}px). ` +
    `The stylesheet did not load — check the served path for this locale.`
  );
  process.exitCode = 1;
}
/* A 390 px viewport must not scroll sideways: the language pills plus the drawer
   button fill the bar, so a wordmark that fails to collapse overflows the page and
   the crop prints clipped. */
if (layout.hOverflow > 1) {
  console.error(`✗ the mobile page overflows horizontally by ${layout.hOverflow}px at ${SHOT_CSS}px.`);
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

/* The crop must not slice a line of type in half. A fixed height lands wherever the
   site's own rhythm puts it, so the measured height is first trimmed back to the last
   element boundary that fits — a paragraph, a button, a section edge — and only then
   captured. Slicing a headline through its descenders reads as a printing mistake.
   The freed pixels go to the band, which has slack at the bottom. */
const cropH = Math.round(SHOT_H / SCALE);
/* Below this the print stops being a product shot: the band would eat the page. */
const MIN_SHOT_CSS = Math.ceil((H - BAND_LIMIT) / SCALE);
/* The band must always be tall enough for its own copy. `measured.content` is the
   band's natural height in card pixels; converted back to CSS pixels of the shot it
   is the floor below which the crop may never go, so a locale whose band runs a line
   taller (Spanish does) cannot be squeezed and clipped by an optimistic snap. */
/* The ceiling for the shot is set by what the band needs, not by a fraction of the
   card: the band's own measured height plus its padding converts back to CSS pixels,
   and the crop may never grow so far that the band would have to clip. */
const BAND_MIN_CSS = Math.ceil((measured.content + Math.round(PAD_TOP * 0.62) + PAD_BOTTOM + BAND_SLACK) / SCALE);
const MAX_SHOT_CSS = Math.floor(H / SCALE) - BAND_MIN_CSS - 2;

const snapped = await shotPage.evaluate(({ limit, minShot, maxShot }) => {
  /* Where may the crop land? Only where no protected box straddles it.
     Measured failures that drove this, in order:
       - a fixed height sliced the hero headline's second line through its glyphs;
       - snapping to the nearest element edge cut the CTA pill in half, because a
         button's own top/bottom is an edge but the space inside it is not a cut point;
       - when the pill's bottom sat past the last usable y, no candidate survived above
         it and the fallback landed back inside the pill.
     So: prefer a clean edge at or past the target, but if the only thing there is a
     box that cannot finish, cut at that box's TOP instead. Trimming a little early
     beats printing half a button. */
  const edges = new Set();
  const boxes = [];

  document.querySelectorAll("button, .btn, img, figure, picture, .hero__media, svg").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.height > 8 && r.width > 8) boxes.push({ top: r.top, bottom: r.bottom });
  });

  const lines = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.height > 0) edges.add(Math.round(r.bottom));
      }
    }
  };
  document.querySelectorAll("h1, h2, h3, p, li, figcaption, dd, dt").forEach(lines);
  document.querySelectorAll("main *, header *").forEach((el) => {
    if (el.children.length) return;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > 0) edges.add(Math.round(r.bottom));
  });

  /* Also available: a protected box's top, which is always a safe place to stop. */
  /* A box's own bottom is a valid stopping point: it prints the button whole. */
  boxes.forEach((b) => { edges.add(Math.floor(b.top)); edges.add(Math.ceil(b.bottom)); });

  const insideBox = (y) => boxes.some((b) => y > b.top + 1 && y < b.bottom - 1);
  /* A cut flush with a box's bottom prints the box whole, which is ideal. Reject only
     a cut that leaves its rounded corners hanging just below the edge. */
  const tooTight = (y) => boxes.some((b) => {
    const gap = y - b.bottom;
    return gap > 0.5 && gap < 10;
  });
  const usable = (y) => y >= minShot && y <= maxShot && !insideBox(y) && !tooTight(y);
  const sorted = [...edges].filter((y) => Number.isFinite(y)).sort((a, b) => a - b);

  const target = Math.min(limit, maxShot);
  const atOrPast = sorted.filter((y) => y >= target && usable(y));
  let best;
  if (atOrPast.length) {
    /* Reaching a CTA's bottom beats stopping at the first text line past the target,
       which used to cut the hero off above its own button. */
    const ctaBottoms = boxes.map((b) => Math.ceil(b.bottom))
      .filter((y) => y > target && y <= maxShot && usable(y)).sort((a, b) => a - b);
    best = ctaBottoms.length ? ctaBottoms[0] : atOrPast[0];
  } else {
    const before = sorted.filter((y) => y < target && usable(y));
    best = before.length ? before[before.length - 1] : Math.min(Math.max(limit, minShot), maxShot);
  }
  return { best, limit, maxShot, target, n: sorted.length };
}, { limit: cropH, minShot: MIN_SHOT_CSS, maxShot: MAX_SHOT_CSS });

const snapBest = snapped.best;
const snappedH = snapBest;
if (snappedH !== cropH) {
  console.log(`  crop: ${cropH} -> ${snappedH} CSS px (band floor ${BAND_MIN_CSS}, max ${MAX_SHOT_CSS})`);
}
const SHOT_CLIP_H = snappedH;
const SHOT_FIT = Math.round(SHOT_CLIP_H * SCALE);

const shot = await shotPage.screenshot({
  encoding: "base64",
  clip: { x: 0, y: 0, width: SHOT_CSS, height: SHOT_CLIP_H },
});

/* ---- pass 3: compose the card ---- */
const cardPage = await browser.newPage();
await cardPage.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
await cardPage.setContent(
  `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${fonts}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:${W}px;height:${H}px;background:${BAND};font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased}
  .card{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:${BAND}}
  .shot-wrap{position:absolute;top:0;left:0;width:${W}px;height:${H - BAND_PX}px;overflow:hidden;background:${PAPER}}
  .shot-wrap img{width:100%;display:block}
  /* Two-tone seam, paper above / ink below. A tint alone cannot separate the band
     from a screenshot whose bottom edge lands on a near-white section, and the
     screenshot's crop is not predictable per site. Each stroke separates from the
     thing it touches, so the boundary reads at any crop. */
  .shot-edge{position:absolute;left:0;right:0;top:${H - BAND_PX - px(4)}px;height:${px(4)}px;background:${PAPER}}
  .shot-edge-b{position:absolute;left:0;right:0;top:${H - BAND_PX}px;height:${px(4)}px;background:${INK}}
  /* Top-aligned, not centred: the reader's eye enters at the kicker, and centring
     floated it down into the middle of the band with dead space above it. */
  .band{position:absolute;left:0;right:0;bottom:0;height:${BAND_PX}px;background:${BAND};padding:${Math.round(PAD_TOP * 0.62)}px ${PAD_X}px ${PAD_BOTTOM}px;display:flex;flex-direction:column;justify-content:flex-start}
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
  if (!el) return { size: 30, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > 19 && el.scrollWidth > el.clientWidth + 1) {
    size -= 0.5;
    el.style.fontSize = size + "px";
  }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (urlFit.size < urlFit.start) {
  console.log(`  url: ${t.url.length} chars -> ${urlFit.size}px (from ${urlFit.start}px)`);
}
if (!urlFit.fits) {
  console.error(`✗ the URL still overflows at 20px (${t.url.length} characters). Shorten the code name.`);
  process.exitCode = 1;
}
await new Promise((r) => setTimeout(r, 400));

/* The QR caption is the one line that must not wrap: an address broken across
   lines beside a code is exactly the thing that makes a stranger suspicious. Fit it
   to the column by shrinking, with the same print floor (20 px at 300 dpi is about
   1.7 mm, still legible). */
const qrFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".qr-url");
  if (!el) return { size: 24, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > 16 && el.scrollWidth > el.clientWidth + 1) {
    size -= 0.5;
    el.style.fontSize = size + "px";
  }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (qrFit.size < qrFit.start) {
  console.log(`  qr caption: ${t.qrUrl.length} chars -> ${qrFit.size}px (from ${qrFit.start}px)`);
}
if (!qrFit.fits) {
  console.error(`\u2717 the QR caption still overflows at 16px (${t.qrUrl.length} characters).`);
  process.exitCode = 1;
}

const byFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".byline");
  if (!el) return { size: 23, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > 18 && el.scrollWidth > el.clientWidth + 1) { size -= 0.5; el.style.fontSize = size + "px"; }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (byFit.size < byFit.start) console.log(`  byline: -> ${byFit.size}px (from ${byFit.start}px)`);
if (!byFit.fits) { console.error("\u2717 the byline still overflows at 18px"); process.exitCode = 1; }

const cmpFit = await cardPage.evaluate(() => {
  const box = document.querySelector(".cmp");
  if (!box) return { fits: true };
  /* Shrink the two value spans until the box stops overflowing. The labels are
     flex:none already; the values are what carry the money. */
  const spans = [...document.querySelectorAll(".cmp__row--was > span:last-child")];
  let guard = 0;
  const rowEl = document.querySelector(".cmp__row--was");
  const overflows = () => {
    const sr = spans[0] ? spans[0].getBoundingClientRect() : null;
    if (!sr) return false;
    const cs = getComputedStyle(rowEl);
    const contentRight = rowEl.getBoundingClientRect().right - parseFloat(cs.paddingRight);
    return sr.right > contentRight + 1 || box.scrollWidth > box.clientWidth + 1;
  };
  while (overflows() && guard < 120) {
    guard++;
    let biggest = null, biggestSize = 0;
    spans.forEach((el) => {
      const s = parseFloat(getComputedStyle(el).fontSize);
      if (s > biggestSize) { biggestSize = s; biggest = el; }
    });
    if (!biggest || biggestSize <= 20) break;
    biggest.style.fontSize = (biggestSize - 0.5) + "px";
  }
  return { fits: !overflows(),
           sizes: spans.map((e) => Math.round(parseFloat(getComputedStyle(e).fontSize))),
           };
});
if (!cmpFit.fits) { console.error("\u2717 the price box still overflows"); process.exitCode = 1; }
else if (cmpFit.sizes.length) { console.log(`  price box fitted: strike value ${cmpFit.sizes[0]}px`); }

const wasFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".cmp__row--was > span:last-child");
  if (!el) return { size: 28, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > 17 && el.scrollWidth > el.clientWidth + 1) { size -= 0.5; el.style.fontSize = size + "px"; }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (wasFit.size < wasFit.start) console.log(`  from-scratch price: -> ${wasFit.size}px (from ${wasFit.start}px)`);
if (!wasFit.fits) { console.error("\u2717 the from-scratch price still wraps at 20px"); process.exitCode = 1; }

/* The headline is one line: it states the whole offer in a sentence, and wrapping it
   turns the band's top into a paragraph. Fit by tightening the tracking first, then
   the size, to a floor that still reads at arm's length. */
const headFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".headline");
  if (!el) return { size: 58, ls: -0.02, fits: true };
  const startSize = parseFloat(getComputedStyle(el).fontSize);
  let ls = -0.02;
  while (ls > -0.05 && el.scrollWidth > el.clientWidth + 1) { ls -= 0.005; el.style.letterSpacing = ls + "em"; }
  let size = startSize;
  while (size > startSize * 0.62 && el.scrollWidth > el.clientWidth + 1) { size -= 0.5; el.style.fontSize = size + "px"; }
  return { size, startSize, ls, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (!headFit.fits) { console.error("\u2717 the headline still overflows one line"); process.exitCode = 1; }
else if (headFit.size < headFit.startSize || headFit.ls < -0.02) {
  console.log(`  headline fitted: ${headFit.size}px, tracking ${headFit.ls.toFixed(3)}em`);
}

/* The kicker is one line or it breaks the band's height. Tighten its tracking first
   (cheap, no size change), then shrink it if it still will not fit. */
const kickFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".kicker");
  if (!el) return { size: 33, ls: 0.1, fits: true };
  const startSize = parseFloat(getComputedStyle(el).fontSize);
  let ls = 0.1;
  while (ls > 0.02 && el.scrollWidth > el.clientWidth + 1) { ls -= 0.01; el.style.letterSpacing = ls + "em"; }
  let size = startSize;
  while (size > startSize * 0.75 && el.scrollWidth > el.clientWidth + 1) { size -= 0.5; el.style.fontSize = size + "px"; }
  return { size, startSize, ls, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (!kickFit.fits) { console.error("\u2717 the kicker still overflows its line"); process.exitCode = 1; }
else if (kickFit.size < kickFit.startSize || kickFit.ls < 0.1) {
  console.log(`  kicker fitted: ${kickFit.size}px, tracking ${kickFit.ls}em`);
}

const whenFit = await cardPage.evaluate(() => {
  const el = document.querySelector(".when");
  if (!el) return { size: 25, fits: true };
  const start = parseFloat(getComputedStyle(el).fontSize);
  let size = start;
  while (size > start * 0.75 && el.scrollWidth > el.clientWidth + 1) { size -= 0.5; el.style.fontSize = size + "px"; }
  return { size, start, fits: el.scrollWidth <= el.clientWidth + 1 };
});
if (!whenFit.fits) { console.error("\u2717 the deadline still wraps"); process.exitCode = 1; }
else if (whenFit.size < whenFit.start) console.log(`  deadline fitted: ${whenFit.size}px`);

/* ---- verify placement before saving ---- */
const fit = await cardPage.evaluate(() => {
  const band = document.querySelector(".band");
  const bb = band.getBoundingClientRect();
  const out = {
    clipped: [],
    /* the last visible element must sit near the band's bottom padding, or the card
       has a dead strip under the price that the eye reads as an error */
    slackBottom: Math.round(bb.bottom - band.lastElementChild.getBoundingClientRect().bottom),
    slackTop: Math.round(band.firstElementChild.getBoundingClientRect().top - bb.top),
  };
  document.querySelectorAll(".kicker,.headline,.cmp,.equiv,.when,.url,.byline,.qr,.qr-url,.qr-hint").forEach((el) => {
    const r = el.getBoundingClientRect();
    const key = el.className.split(" ")[0];
    if (r.right > window.innerWidth + 1) out.clipped.push(key + ":right");
    if (r.bottom > bb.bottom + 1) out.clipped.push(key + ":below");
    if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(key + ":scroll");
  });
  return out;
});

const slackLimit = PAD_BOTTOM + px(6);
/* The band is centred in whatever height the snapped crop leaves, so slack can sit on
   both edges. What reads as a mistake is slack on ONE edge only; balanced slack is the
   margin of a centred block. Allow a wider bottom slack only when the top matches it. */
const balanced = Math.abs(fit.slackBottom - fit.slackTop) <= px(28);
console.log("card fit:", JSON.stringify(fit));
if (fit.clipped.length) {
  console.error(`✗ clipped: ${[...new Set(fit.clipped)].join(", ")}`);
  process.exitCode = 1;
}
if (fit.slackBottom > slackLimit && !balanced) {
  console.error(`✗ dead strip of ${fit.slackBottom}px under the copy (limit ${slackLimit}, top ${fit.slackTop})`);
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
console.log(`  website print: ${SHOT_FIT}px · pitch band: ${H - SHOT_FIT}px · slack under copy: ${fit.slackBottom}px`);
console.log(`  band ${BAND} · accent ${ACCENT} · muted ${MUTED} · strike ${STRIKE}`);
console.log(`  URL: ${URL}`);

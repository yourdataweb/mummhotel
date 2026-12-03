#!/usr/bin/env node
/**
 * Proves the paid-gate behaviour of the offer panel for THIS site: a site the
 * registry reports as paid renders neither the card nor the sticky bar, and every
 * other outcome leaves the offer exactly as before.
 *
 * The page is served at its REAL hostname, because the offer panel derives the
 * domain and subdomain it asks about from location.hostname. Serving from
 * 127.0.0.1 would have the probe ask the registry about 127.0.0.1 and prove
 * nothing. Every request is intercepted and answered from disk (site) or by the
 * case handler (registry).
 *
 *   node scripts/verify-paid.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const biz = JSON.parse(readFileSync(join(ROOT, "src/data.json"), "utf8"));

const SLUG = biz.slug;
const DOMAIN = biz.siteDomain || "vilanovailageltru.info";
const SITE_ORIGIN = (biz.siteUrl || `https://${SLUG}.${DOMAIN}`).replace(/\/+$/, "");
const HOST = new URL(SITE_ORIGIN).hostname;
const REGISTRY_HOST = "websites.datarellie.com";

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".woff2": "font/woff2", ".webmanifest": "application/manifest+json",
  ".xml": "application/xml", ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
};

function localFile(pathname) {
  let p = decodeURIComponent(pathname.split("?")[0]);
  if (p === "" || p.endsWith("/")) p += "index.html";
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT) || !existsSync(file)) return null;
  return file;
}

const fails = [], passes = [];
const ok = (c, label, extra = "") => {
  if (c) passes.push(label);
  else fails.push(label + (extra ? ` — ${extra}` : ""));
};

const browser = await puppeteer.launch({ args: ["--no-sandbox"] });

async function run({ name, handler, expectOffer }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const seen = [];
  const missing = [];

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const u = new URL(req.url());
    if (u.hostname === REGISTRY_HOST && u.pathname === "/websites") {
      seen.push(req.url());
      const out = handler();
      if (out === null) { req.abort("failed").catch(() => {}); return; }
      req.respond({
        status: out.status || 200,
        headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
        body: out.body,
      }).catch(() => {});
      return;
    }
    if (u.hostname === HOST) {
      const file = localFile(u.pathname);
      if (!file) { missing.push(u.pathname); req.respond({ status: 404, body: "404" }).catch(() => {}); return; }
      req.respond({
        status: 200,
        headers: { "content-type": MIME[extname(file)] || "application/octet-stream" },
        body: readFileSync(file),
      }).catch(() => {});
      return;
    }
    req.abort().catch(() => {});
  });

  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(SITE_ORIGIN + "/", { waitUntil: "networkidle2", timeout: 30000 });

  await new Promise((r) => setTimeout(r, 6200));

  const afterWait = await page.evaluate(() => ({
    card: !!document.getElementById("sm-offer-card"),
    bar: !!document.getElementById("sm-offer-bar"),
    barOn: document.body.classList.contains("obar-on"),
    barH: getComputedStyle(document.documentElement).getPropertyValue("--offer-bar-h").trim(),
    host: location.hostname,
  }));

  await page.evaluate(async () => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    await new Promise((r) => setTimeout(r, 400));
  });
  const afterScroll = await page.evaluate(() => ({
    card: !!document.getElementById("sm-offer-card"),
    bar: !!document.getElementById("sm-offer-bar"),
  }));

  const offered = afterWait.card || afterWait.bar || afterScroll.card || afterScroll.bar;
  const tag = `[${name}]`;

  ok(afterWait.host === HOST, `${tag} served at the real host`, afterWait.host);
  ok(seen.length === 1, `${tag} one registry request`, `saw ${seen.length}: ${seen.join(", ")}`);
  if (seen.length) {
    const q = new URL(seen[0]).searchParams;
    ok(q.get("domain") === DOMAIN, `${tag} asks for the parent domain`, seen[0]);
    ok(q.get("subdomain") === SLUG, `${tag} asks for the site subdomain`, seen[0]);
  }
  ok(offered === expectOffer, `${tag} offer ${expectOffer ? "shown" : "suppressed"}`,
    `card(wait)=${afterWait.card} bar(wait)=${afterWait.bar} card(scroll)=${afterScroll.card} bar(scroll)=${afterScroll.bar}`);
  if (!expectOffer) {
    ok(afterWait.barH === "" || afterWait.barH === "0px", `${tag} no bar height reserved`, afterWait.barH);
    ok(!afterWait.barOn, `${tag} no obar-on class`);
  }
  ok(missing.length === 0, `${tag} every site asset resolved`, missing.join(", ").slice(0, 160));
  ok(errors.length === 0, `${tag} no page errors`, errors.join(" | ").slice(0, 200));

  console.log(`${tag} offer=${offered} expected=${expectOffer}  ${seen[0] ? new URL(seen[0]).search : ""}`);
  await ctx.close();
}

const record = (extra) => () => ({
  body: JSON.stringify({ websites: [Object.assign({
    url: SITE_ORIGIN + "/", domain: DOMAIN, subdomain: SLUG, name: biz.name || "",
  }, extra)] }),
});

await run({ name: "paid=true", handler: record({ paid: true }), expectOffer: false });
await run({ name: "paid=false", handler: record({ paid: false }), expectOffer: true });
await run({ name: "paid absent", handler: record({}), expectOffer: true });
await run({ name: "paid=\"true\" string", handler: record({ paid: "true" }), expectOffer: true });
await run({ name: "empty list", handler: () => ({ body: JSON.stringify({ websites: [] }) }), expectOffer: true });
await run({ name: "network failure", handler: () => null, expectOffer: true });
await run({ name: "500", handler: () => ({ status: 500, body: "{}" }), expectOffer: true });
await run({ name: "garbage body", handler: () => ({ body: "<html>not json</html>" }), expectOffer: true });
await run({
  name: "paid other site",
  handler: () => ({ body: JSON.stringify({ websites: [{
    url: `https://prink.${DOMAIN}/`, domain: DOMAIN,
    subdomain: "prink", name: "Prink", paid: true }] }) }),
  expectOffer: true,
});

await browser.close();

console.log(`\n${passes.length} passed, ${fails.length} failed`);
if (fails.length) { for (const f of fails) console.log("✗ " + f); process.exit(1); }

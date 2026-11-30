/**
 * Language router assertions.
 *
 * Source of truth: yourdataweb/site-components (verify-snippets.mjs).
 *
 * The router is the one behaviour that cannot be checked by reading the DOM of a
 * single page: it is about where a visit *lands*. So it is driven here with real
 * navigations and a stubbed browser language, exactly the way the failure mode
 * appears — a Spanish-speaking visitor opening the root and reading Catalan.
 *
 * `stubBrowserLanguage` runs before any page script, which is the only reliable way to
 * change navigator.language in Chrome: --lang and CDP's setLocaleOverride both
 * leave navigator.languages at the host locale (measured).
 */

/* Serialized into the page, so it must take its data as an argument rather than
   close over it: puppeteer sends the function's source text, and a closure
   silently loses the value — the suite then measures the host browser's
   language instead of the one it asked for. */
export const stubBrowserLanguage = (tags) => {
  Object.defineProperty(navigator, "languages", { get: () => tags, configurable: true });
  Object.defineProperty(navigator, "language", { get: () => tags[0], configurable: true });
};

/**
 * @param {object} o
 * @param {import("puppeteer").Browser} o.browser
 * @param {string} o.baseUrl  origin root, with a trailing slash
 * @param {string} o.defaultCode locale served at the root
 * @param {object[]} o.langs   the site's locale list (code, name, dir)
 * @param {(cond:boolean,label:string,extra?:string)=>void} o.ok
 * @param {string} [o.tag]    prefix for failure labels
 */
export async function verifyLanguageRouting({ browser, baseUrl, defaultCode, langs, ok, tag = "lang router" }) {
  const codes = langs.map((l) => l.code);
  const others = codes.filter((c) => c !== defaultCode);

  /* A fresh context per scenario: a stored pick from one would silence the next. */
  const run = async (fn) => {
    const ctx = await browser.createBrowserContext();
    try { return await fn(ctx); } finally { await ctx.close(); }
  };

  /* Headless Chrome announces itself as "HeadlessChrome", which the router's
     crawler guard matches — correctly, since a headless fetch is exactly what it
     must not route. The suite drives a browser, not a crawler, so it marks the
     document as such before any page script runs. */
  const asBrowser = (page) => page.evaluateOnNewDocument(() => {
    window.__langRouterTest = true;
  });

  /* Land on `url` and report where the browser settled, plus the html lang. */
  const landOn = async (ctx, url, languages) => {
    const page = await ctx.newPage();
    await asBrowser(page);
    if (languages) await page.evaluateOnNewDocument(stubBrowserLanguage, languages);
    await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });
    const out = await page.evaluate(() => ({
      lang: (document.documentElement.getAttribute("lang") || "").toLowerCase().split("-")[0],
      stored: (function () { try { return localStorage.getItem("site-lang"); } catch (e) { return null; } })(),
    }));
    return { url: page.url(), lang: out.lang, stored: out.stored, page };
  };

  /* 1. ?lang= is the supported override and must work from the root. */
  for (const code of others) {
    const got = await run((ctx) => landOn(ctx, `${baseUrl}?lang=${code}`, ["ca-ES"]));
    const want = new RegExp(`/${code === defaultCode ? "" : code + "/"}$`);
    ok(want.test(got.url.replace(/\/$/, "/")), `[${tag}] ?lang=${code} lands on the ${code} page`, got.url);
    ok(got.lang === code, `[${tag}] ?lang=${code} renders lang="${code}"`, got.lang);
    ok(got.stored === code, `[${tag}] ?lang=${code} is remembered`, String(got.stored));
  }
  {
    const got = await run((ctx) => landOn(ctx, `${baseUrl}?lang=${defaultCode}`, ["es-ES"]));
    ok(!new RegExp(`/${defaultCode}/$`).test(got.url), `[${tag}] ?lang=${defaultCode} stays on the default page`, got.url);
    ok(got.lang === defaultCode, `[${tag}] ?lang=${defaultCode} renders lang="${defaultCode}"`, got.lang);
  }

  /* 2. The browser language decides, but only among published locales. */
  for (const code of others) {
    const got = await run((ctx) => landOn(ctx, baseUrl, [`${code}-XX`, code]));
    const want = new RegExp(`/${code}/$`);
    ok(want.test(got.url), `[${tag}] browser language ${code} opens the ${code} page`, got.url);
    ok(got.stored === null || got.stored === "", `[${tag}] browser-language hop is not stored as a choice`, String(got.stored));
  }
  {
    const got = await run((ctx) => landOn(ctx, baseUrl, ["fr-FR", "fr"]));
    ok(!/\/(es|en)\/$/.test(got.url), `[${tag}] an unpublished browser language keeps the default page`, got.url);
    ok(got.lang === defaultCode, `[${tag}] unpublished browser language renders the default`, got.lang);
  }

  /* 3. A hand pick wins over the browser, on every later visit. */
  {
    const got = await run(async (ctx) => {
      const page = await ctx.newPage();
      await asBrowser(page);
      /* Start from a locale that is not the default so the stored value is the
         only thing between the browser's language and the landing page. */
      const seed = others[0] || defaultCode;
      await page.goto(`${baseUrl}${seed === defaultCode ? "" : seed + "/"}`, { waitUntil: "networkidle2" });
      await page.evaluate((k) => localStorage.setItem("site-lang", k), defaultCode);
      await page.evaluateOnNewDocument(stubBrowserLanguage, [`${seed}-XX`, seed]);
      await page.goto(baseUrl, { waitUntil: "networkidle2" });
      return {
        url: page.url(),
        lang: (await page.evaluate(() =>
          document.documentElement.getAttribute("lang"))).toLowerCase().split("-")[0],
      };
    });
    ok(!new RegExp(`/${others[0]}/$`).test(got.url),
      `[${tag}] a remembered ${defaultCode} choice beats the browser`, got.url);
    ok(got.lang === defaultCode, `[${tag}] a remembered ${defaultCode} choice renders ${defaultCode}`, got.lang);
  }

  /* 4. A deep link is never bounced: the visitor asked for that language. */
  for (const code of others) {
    const got = await run((ctx) => landOn(ctx, `${baseUrl}${code}/`, [defaultCode, `${defaultCode}-ES`]));
    ok(new RegExp(`/${code}/$`).test(got.url), `[${tag}] a direct /${code}/ link is not bounced`, got.url);
  }

  /* 5. Clicking a language in the switch records the choice and goes there.
     The click is dispatched on the anchor rather than hit-tested at its centre:
     some sites stack a sticky bar or a modal over the open menu, and this check
     is about the router's decision, not about the menu's stacking order, which
     each site's own suite measures. */
  if (others.length) {
    const code = others[0];
    const got = await run(async (ctx) => {
      const page = await ctx.newPage();
      await asBrowser(page);
      await page.goto(baseUrl, { waitUntil: "networkidle2" });
      await page.evaluate((want) => {
        const d = document.querySelector("details.langs");
        if (d) d.setAttribute("open", "");
        const a = document.querySelector(`details.langs a[hreflang="${want}"]`);
        if (a) a.click();
      }, code);
      await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 15000 }).catch(() => null);
      return {
        stored: await page.evaluate(() => { try { return localStorage.getItem("site-lang"); } catch (e) { return null; } }),
        url: page.url(),
      };
    });
    ok(got.stored === code, `[${tag}] picking ${code} in the switch is remembered`, String(got.stored));
    ok(new RegExp(`/${code}/$`).test(got.url), `[${tag}] picking ${code} navigates there`, got.url);
  }
}
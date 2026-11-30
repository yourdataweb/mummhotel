/**
 * Shared verifier assertions: the language switch and the footer credit.
 *
 * Source of truth: yourdataweb/site-components (verify-snippets.mjs).
 * Vendored into every site at scripts/verify-shared.mjs by scripts/sync-shared.mjs
 * and pinned by src/components.lock. Do not edit the copy inside a site.
 *
 * These live in one file because they were about to be pasted into sixteen
 * verify suites. The bug that motivated them — a language switch that grew three
 * pills and ate the business name on a phone — was visible in every suite at
 * once, and none of the suites could see it because each measured its own guess.
 */

/**
 * The DOM probe for the collapsed language switch. Returns a plain object; the
 * caller feeds it to `assertLanguageSwitch` in the page or in Node.
 *
 * Runs inside page.evaluate, so it must be self-contained.
 */
export const LANG_PROBE = `(function () {
  var n = document.querySelector("details.langs[data-langs]");
  if (!n) return { missing: true };
  var toggle = n.querySelector(".langs__toggle");
  var menu = n.querySelector(".langs__menu");
  var links = Array.prototype.slice.call(n.querySelectorAll(".langs__link"));
  var flagsInside = links.every(function (a) {
    var f = a.querySelector(".langs__flag");
    if (!f) return false;
    var ar = a.getBoundingClientRect(), fr = f.getBoundingClientRect();
    return fr.top >= ar.top - 0.5 && fr.bottom <= ar.bottom + 0.5 &&
           fr.left >= ar.left - 0.5 && fr.right <= ar.right + 0.5;
  });
  var tr = toggle ? toggle.getBoundingClientRect() : { width: 0, height: 0 };
  return {
    toggleW: Math.round(tr.width), toggleH: Math.round(tr.height),
    toggleText: toggle ? (toggle.textContent || "").replace(/\\s+/g, " ").trim() : "",
    detailsOpen: n.hasAttribute("open"),
    menuVisible: menu ? menu.getBoundingClientRect().height > 0 : false,
    menuIsNav: !!(menu && menu.tagName.toLowerCase() === "nav"),
    links: links.length,
    codes: links.filter(function (a) { return !!a.querySelector(".langs__code"); }).length,
    names: links.filter(function (a) {
      var nm = a.querySelector(".langs__name");
      return nm && nm.textContent.trim().length > 1;
    }).length,
    current: n.querySelectorAll('.langs__link[aria-current="true"]').length,
    flagsInside: flagsInside,
  };
})()`;

/**
 * Assertions for one locale of one site.
 * `code` is the locale being checked, `langs` the locale list from
 * src/locales.json, `info` the LANG_PROBE result, and `ok(cond, label, extra)`
 * the suite's own reporter.
 */
export function assertLanguageSwitch({ code, langs, info, ok }) {
  ok(!info.missing, `[${code}] language switch present`);
  if (info.missing) return;

  // Closed state: one flag and the current code, not every language at once.
  ok(info.detailsOpen === false, `[${code}] language menu starts closed`);
  ok(info.menuVisible === false, `[${code}] language menu is not painted while closed`);
  ok(info.toggleH === 32, `[${code}] language trigger is 32px tall at desktop`,
    `${info.toggleH}px`);
  ok(info.toggleW < 110, `[${code}] closed trigger shows one flag, not every language`,
    `${info.toggleW}px`);
  ok(new RegExp(`^${code}\\b`, "i").test(info.toggleText),
    `[${code}] closed trigger names the current language`, info.toggleText);

  // Open state content, measured without opening: the links exist and are whole.
  ok(info.menuIsNav, `[${code}] the language menu is a nav landmark`);
  ok(info.links === langs.length, `[${code}] one language link per locale`,
    String(info.links));
  ok(info.codes === info.links, `[${code}] every language link shows its code`,
    `${info.codes}/${info.links}`);
  ok(info.names === info.links, `[${code}] every language link shows its own name`,
    `${info.names}/${info.links}`);
  ok(info.current === 1, `[${code}] exactly one language is marked current`,
    String(info.current));
  ok(info.flagsInside, `[${code}] every flag sits inside its link`);
}

/**
 * The DOM probe for the footer credit. Self-contained for page.evaluate.
 * `buildYear` is passed in so the assertion compares against the build's clock,
 * not the browser's.
 */
export const CREDIT_PROBE = `(function () {
  var el = document.querySelector("footer .sm-credit");
  if (!el) return { missing: true };
  var link = el.querySelector("a");
  var footer = el.closest("footer");
  var nodes = [].slice.call(footer.querySelectorAll("*"));
  var lastBlock = nodes.filter(function (n) { return n.textContent.trim().length > 0; }).pop();
  return {
    text: el.textContent.replace(/\\s+/g, " ").trim(),
    year: (el.querySelector(".sm-credit__year") || {}).textContent || "",
    href: link ? link.getAttribute("href") : "",
    linkText: link ? link.textContent.trim() : "",
    isLast: lastBlock === el || el.contains(lastBlock),
    /* Every page must state the year once. Before this the footer carried the
       business's own "© 2026 <Business>" line as well as the shared one. */
    copyrightCount: (document.body.innerText.match(/©/g) || []).length,
  };
})()`;

/**
 * Assertions for the footer credit. The exact string is the requirement, so the
 * literal lives here and not in sixteen templates to drift apart.
 */
export function assertFooterCredit({ code, info, ok, buildYear = new Date().getFullYear() }) {
  const want = `© ${buildYear} Data Rellie S.L. https://www.vilanovailageltru.info/`;
  ok(!info.missing, `[${code}] footer credit present`);
  if (info.missing) return;
  ok(info.text === want, `[${code}] footer credit reads exactly the required line`, info.text);
  ok(info.year === String(buildYear), `[${code}] credit year is the build year`, info.year);
  ok(info.href === "https://www.vilanovailageltru.info/",
    `[${code}] credit links the group site`, info.href);
  ok(info.linkText === "https://www.vilanovailageltru.info/",
    `[${code}] credit shows the URL as text, not "our site"`, info.linkText);
  ok(info.isLast, `[${code}] credit is the last thing in the footer`);
  ok(info.copyrightCount === 1,
    `[${code}] the year is stated once in the footer`, `${info.copyrightCount} © marks`);
}

/**
 * The offer backdrop must dim the page, not erase it.
 *
 * It shipped at blur(3px), which made the site behind the panel unreadable: the
 * panel is meant to sit over a page the visitor can still recognise as theirs.
 * 1px keeps the separation and the recognition. Asserted as a value because
 * "looks fine" is what produced 3px in the first place.
 */
export const BACKDROP_PROBE = `(function () {
  var b = document.querySelector(".sm-offer__backdrop");
  if (!b) return { missing: true };
  var cs = getComputedStyle(b);
  return {
    blur: (cs.backdropFilter || cs.webkitBackdropFilter || "none").trim(),
    background: cs.backgroundColor,
  };
})()`;

export function assertOfferBackdrop({ code, info, ok }) {
  ok(!info.missing, `[${code}] offer backdrop present`);
  if (info.missing) return;
  ok(info.blur === "blur(1px)", `[${code}] offer backdrop blur is 1px`, info.blur);
  ok(/^rgba?\(/.test(info.background), `[${code}] offer backdrop still dims the page`,
    info.background);
}

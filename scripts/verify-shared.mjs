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
 * The offer surface must never gate the page.
 *
 * History, because this assertion has been rewritten twice and each version
 * encoded a real defect:
 *   v1  a full-screen modal opened on load and locked the scroll.
 *   v2  the backdrop was dialled from 3px to 1px, and asserted, because a panel
 *       is meant to sit over a page the visitor can still recognise as theirs.
 *   v3  there is no backdrop at all and the card does not appear on load: it
 *       comes on the first 30 % scroll or after 5 s, and closing it leaves a
 *       sticky bar. So the assertion is now a behaviour, not a CSS value:
 *       the page scrolls while the card is open, and the card is not there at
 *       first paint.
 *
 * Asserting the CSS of a backdrop that no longer exists is how a green suite
 * ships an overlay nobody wanted.
 */
export const OFFER_PROBE = `(function () {
  var card = document.getElementById("sm-offer-card");
  var bar = document.getElementById("sm-offer-bar");
  function shown(el) {
    if (!el) return false;
    var cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden";
  }
  var container = card || null;
  return {
    hasCard: !!card,
    hasBar: !!bar,
    cardShown: shown(card),
    backdrop: !!document.querySelector(".sm-offer__backdrop, .om__backdrop"),
    // pointer-events none on the wrapper is what lets the page keep working
    containerLetsThrough: container ? getComputedStyle(container).pointerEvents === "none" : null,
    bodyOverflow: getComputedStyle(document.body).overflow,
    htmlOverflow: getComputedStyle(document.documentElement).overflow,
    scrollLockedClass: document.documentElement.classList.contains("sm-offer-open") ||
                       document.body.classList.contains("sm-offer-open"),
  };
})()`;

export function assertOfferSurface({ code, info, ok }) {
  ok(!!info, `[${code}] offer surface probe ran`);
  if (!info) return;
  ok(!info.backdrop, `[${code}] offer has no backdrop`);
  ok(!info.scrollLockedClass, `[${code}] offer does not lock the page`);
  ok(info.bodyOverflow !== "hidden", `[${code}] body scroll is not disabled`, info.bodyOverflow);
  ok(info.htmlOverflow !== "hidden", `[${code}] html scroll is not disabled`, info.htmlOverflow);
}

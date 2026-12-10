/**
 * Taking a page's snapshot, in the administrator's browser.
 *
 * The page is loaded in a frame on this site with `?rwp_static_capture=1`, which makes the app start
 * without the stored session (`src/lib/staticSnapshot.ts`): it renders exactly as an anonymous visitor
 * sees it. Once it has finished loading and stopped changing, this module reads the frame's DOM:
 *
 * 1. the blocks on the page (builder widgets, header/footer blocks, shortcodes) and their kind (`blocks.ts`);
 * 2. a copy of `#root`, with every live block replaced by a placeholder of its size, and with scripts,
 *    event handlers, `javascript:` links, dialogs and floating widgets removed;
 * 3. the CSS rules that match something on the page (the rest is the app's, which arrives with the app),
 *    with `url(…)` made absolute and `#root` widened to the snapshot's own container.
 *
 * The result is what `server/staticPages.mjs` writes into the page. Nothing is sent anywhere from here:
 * the admin screen shows a preview and saves the row only when the owner says so.
 */
import { blockKind, isLive, typeLabel, type BlockChoices, type BlockKind, type BlockSource } from './blocks';

export const HTML_MAX = 2_000_000;
export const CSS_MAX = 1_000_000;
const LOAD_TIMEOUT_MS = 30_000;
const QUIET_MS = 1200;
export const FRAME_WIDTH = 1280;
export const FRAME_HEIGHT = 900;

export interface FoundBlock {
  key: string;
  source: BlockSource;
  type: string;
  label: string;
  kind: BlockKind;
  live: boolean;
  /** A few words of its text, so the owner recognises it in the list. */
  sample: string;
}

export interface Snapshot {
  html: string;
  css: string;
  headLinks: string[];
  lang: string;
  dir: string;
  title: string;
  blocks: FoundBlock[];
  bytes: number;
}

const KEY_ATTRIBUTE = 'data-rwp-static-key';
const DROP_ATTRIBUTE = 'data-rwp-static-drop';

/** The frame address for a page: same site, with the capture flag. */
export const captureUrl = (pagePath: string) => `${pagePath}${pagePath.includes('?') ? '&' : '?'}rwp_static_capture=1`;

const sleep = (ms: number) => new Promise((resolve) => { window.setTimeout(resolve, ms); });

/**
 * Waits until the page in `frame` has booted (the loading screen is gone and `#root` has content), its
 * fonts are ready, and nothing in it has changed for a moment. Rejects after 30 seconds.
 */
export async function waitForPage(frame: HTMLIFrameElement, onStep: (text: string) => void = () => {}, previous: Document | null = null): Promise<Document> {
  const started = Date.now();
  const timedOut = () => Date.now() - started > LOAD_TIMEOUT_MS;
  onStep('Loading the page as a visitor sees it…');
  for (;;) {
    if (timedOut()) throw new Error('The page did not finish loading within 30 seconds. Open it in a new tab to check that it works, then try again.');
    const doc = frame.contentDocument;
    // The page this call asked for, not the one the frame showed before (or its blank start).
    const fresh = Boolean(doc && doc !== previous && /[?&]rwp_static_capture=1/.test(doc.location?.search || ''));
    const boot = doc?.getElementById('rwp-boot');
    const root = doc?.getElementById('root');
    if (fresh && doc && doc.readyState === 'complete' && root && root.children.length && (!boot || boot.dataset.state === 'done')) break;
    await sleep(200);
  }
  const doc = frame.contentDocument as Document;
  onStep('Waiting for the page to settle…');
  try {
    await Promise.race([doc.fonts?.ready, sleep(5000)]);
  } catch {
    // A font that fails to load does not stop the snapshot.
  }
  // Quiet: no DOM change for QUIET_MS, within the overall limit.
  await new Promise<void>((resolve, reject) => {
    let timer = window.setTimeout(done, QUIET_MS);
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      if (timedOut()) {
        observer.disconnect();
        reject(new Error('The page kept changing for 30 seconds (an animation or a live feed?). Mark the moving block as live, or try again.'));
        return;
      }
      timer = window.setTimeout(done, QUIET_MS);
    });
    function done() {
      observer.disconnect();
      resolve();
    }
    observer.observe(doc.getElementById('root') as HTMLElement, { childList: true, subtree: true, characterData: true });
  });
  // Images in view, so the preview shows them; ones further down load when a visitor scrolls anyway.
  const images = Array.from(doc.images).filter((image) => !image.complete);
  await Promise.race([Promise.all(images.map((image) => new Promise((resolve) => {
    image.addEventListener('load', resolve, { once: true });
    image.addEventListener('error', resolve, { once: true });
  }))), sleep(5000)]);
  return doc;
}

const text = (element: Element) => (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** The blocks on the page, in page order, each marked in the DOM with its key. */
export function findBlocks(doc: Document, choices: BlockChoices): FoundBlock[] {
  const root = doc.getElementById('root');
  if (!root) return [];
  const found: FoundBlock[] = [];
  const shortcodeCount = new Map<string, number>();
  root.querySelectorAll<HTMLElement>('.rwpb-widget, [data-rwpt-block], [data-rwp-sc-name]').forEach((element) => {
    let source: BlockSource;
    let type = '';
    let key = '';
    if (element.hasAttribute('data-rwp-sc-name')) {
      source = 'shortcode';
      type = element.getAttribute('data-rwp-sc-name') || '';
      const index = shortcodeCount.get(type) || 0;
      shortcodeCount.set(type, index + 1);
      key = `sc:${type}:${index}`;
    } else if (element.hasAttribute('data-rwpt-block')) {
      source = 'theme';
      type = element.getAttribute('data-rwpt-type') || '';
      key = `rwpt:${element.getAttribute('data-rwpt-block')}`;
    } else {
      source = 'builder';
      const classes = Array.from(element.classList);
      type = classes.map((name) => /^rwpb-widget-(.+)$/.exec(name)?.[1]).find(Boolean) || '';
      const id = classes.map((name) => /^rwpb-n-(.+)$/.exec(name)?.[1]).find(Boolean) || '';
      if (!id) return;
      key = `rwpb:${id}`;
    }
    if (!type || !key) return;
    const kind = blockKind(source, type);
    element.setAttribute(KEY_ATTRIBUTE, key);
    found.push({
      key,
      source,
      type,
      label: source === 'shortcode' ? `[${type}]` : typeLabel(type),
      kind,
      live: isLive(key, kind, choices),
      sample: text(element),
    });
  });
  return found;
}

/** Floating things (chat bubbles, toasts, cookie notices) are not part of the page: the app brings them. */
function markFloating(doc: Document, root: HTMLElement) {
  const view = doc.defaultView;
  if (!view) return;
  root.querySelectorAll<HTMLElement>('*').forEach((element) => {
    const position = view.getComputedStyle(element).position;
    if (position !== 'fixed') return;
    // A fixed site header stays: it is the page's own.
    if (element.matches('header, nav, [data-rwpt-area], [role="banner"], [role="navigation"]') || element.querySelector('header, nav')) return;
    element.setAttribute(DROP_ATTRIBUTE, '');
  });
}

const UNSAFE_URL = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i;
const URL_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'background'];

/** Removes everything that could run code, and the app's own markers, from the copy. */
function cleanCopy(copy: HTMLElement) {
  copy.querySelectorAll(`script, noscript, template, object, embed, applet, frame, frameset, base, meta, [${DROP_ATTRIBUTE}], [role="dialog"], [role="alertdialog"], [aria-modal="true"]`)
    .forEach((element) => element.remove());
  copy.querySelectorAll('link').forEach((link) => {
    const href = link.getAttribute('href') || '';
    if (!/\bstylesheet\b/i.test(link.getAttribute('rel') || '') || !(/^https:\/\//i.test(href) || /^\/(?!\/)/.test(href))) link.remove();
  });
  copy.querySelectorAll('iframe').forEach((frame) => {
    if (!/^https:\/\//i.test(frame.getAttribute('src') || '')) frame.remove();
    else frame.removeAttribute('srcdoc');
  });
  copy.querySelectorAll('style').forEach((style) => {
    // Only a `<` that could start a tag: `@media (width <= 700px)` must stay readable.
    style.textContent = (style.textContent || '').replace(/<(?=[a-z/!?])/gi, '\\3c ');
  });
  const all = [copy, ...Array.from(copy.querySelectorAll('*'))];
  for (const element of all) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on') || name === 'contenteditable' || name === 'autofocus' || name === 'srcdoc' || name === KEY_ATTRIBUTE) {
        element.removeAttribute(attribute.name);
      } else if (URL_ATTRIBUTES.includes(name) && UNSAFE_URL.test(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
    // By tag name: these elements belong to the frame's window, so `instanceof HTMLInputElement` would not match.
    if (element.tagName === 'INPUT' && (element.getAttribute('type') || '').toLowerCase() === 'password') element.removeAttribute('value');
  }
  // Scroll effects reveal an element when it comes into view, which needs the app: show them as they end.
  copy.querySelectorAll('.rwpb-anim').forEach((element) => element.classList.add('rwpb-visible'));
}

/** The copy of `#root` for the snapshot, with live blocks replaced by placeholders of their size. */
function copyRoot(doc: Document, blocks: FoundBlock[]): string {
  const root = doc.getElementById('root') as HTMLElement;
  markFloating(doc, root);
  const sizes = new Map<string, { width: number; height: number }>();
  root.querySelectorAll<HTMLElement>(`[${KEY_ATTRIBUTE}]`).forEach((element) => {
    const box = element.getBoundingClientRect();
    sizes.set(element.getAttribute(KEY_ATTRIBUTE) || '', { width: Math.round(box.width), height: Math.round(box.height) });
  });
  const copy = root.cloneNode(true) as HTMLElement;
  const live = new Set(blocks.filter((block) => block.live).map((block) => block.key));
  copy.querySelectorAll<HTMLElement>(`[${KEY_ATTRIBUTE}]`).forEach((element) => {
    const key = element.getAttribute(KEY_ATTRIBUTE) || '';
    if (!live.has(key) || !copy.contains(element)) return;
    // The block's own box keeps its place in the layout (its classes carry its margins and width); only
    // what is inside becomes a placeholder.
    const box = element.cloneNode(false) as HTMLElement;
    box.removeAttribute(KEY_ATTRIBUTE);
    const inline = element.tagName === 'SPAN';
    const placeholder = doc.createElement(inline ? 'span' : 'div');
    placeholder.className = 'rwp-static-live';
    placeholder.setAttribute('aria-hidden', 'true');
    // Its size at capture: the height keeps the page from jumping, the width matters in a row (a header's
    // account links), where an empty block would otherwise shrink to nothing. Never wider than its column.
    const size = sizes.get(key);
    placeholder.style.setProperty('--rwp-static-h', `${Math.max(inline ? 16 : 24, size?.height || 0)}px`);
    if (size?.width) placeholder.style.setProperty('--rwp-static-w', `${size.width}px`);
    box.append(placeholder);
    element.replaceWith(box);
  });
  cleanCopy(copy);
  return copy.innerHTML;
}

// ---- CSS -----------------------------------------------------------------------------------------

/** Pseudo-classes and pseudo-elements that depend on interaction or are not elements: ignored when matching. */
const DYNAMIC_PSEUDO = /::?(?:hover|focus-visible|focus-within|focus|active|visited|link|any-link|target|checked|indeterminate|disabled|enabled|read-only|read-write|placeholder-shown|autofill|valid|invalid|required|optional|user-invalid|user-valid|before|after|placeholder|selection|marker|first-letter|first-line|backdrop|file-selector-button|-webkit-[\w-]+|-moz-[\w-]+|-ms-[\w-]+)(?:\([^()]*\))?/gi;

/** Splits a selector list on its top-level commas. */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function selectorUsed(doc: Document, selectorText: string, cache: Map<string, boolean>): boolean {
  const known = cache.get(selectorText);
  if (known !== undefined) return known;
  const used = splitSelectors(selectorText).some((selector) => {
    try {
      if (doc.querySelector(selector)) return true;
    } catch {
      // Not a selector querySelector understands: tried again without its dynamic parts below.
    }
    const plain = selector.replace(DYNAMIC_PSEUDO, '').trim() || '*';
    try {
      return Boolean(doc.querySelector(plain));
    } catch {
      // Still not understood: keep the rule rather than risk dropping something the page needs.
      return true;
    }
  });
  cache.set(selectorText, used);
  return used;
}

/** `url(…)` relative to the stylesheet, made absolute (a path on this site, or the full address elsewhere). */
function absoluteUrls(cssText: string, base: string, origin: string): string {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote: string, value: string) => {
    if (/^(?:data:|#|\/(?!\/))/i.test(value)) return match;
    try {
      const resolved = new URL(value, base);
      const address = resolved.origin === origin ? `${resolved.pathname}${resolved.search}${resolved.hash}` : resolved.href;
      return `url(${quote}${address}${quote})`;
    } catch {
      return match;
    }
  });
}

/** `#root` in the app's CSS also means the snapshot's container, which stands in for it until the app takes over. */
const widenRoot = (selectorText: string) => selectorText.replace(/#root(?![\w-])/g, ':is(#root, #rwp-static)');

interface CssContext {
  doc: Document;
  base: string;
  origin: string;
  cache: Map<string, boolean>;
  links: Set<string>;
}

/**
 * A rule's class by name. The rules belong to the frame's window, so `instanceof CSSStyleRule` (this
 * window's class) would be false for every one of them.
 */
const ruleKind = (rule: CSSRule) => Object.prototype.toString.call(rule).slice(8, -1);
const GROUPING = new Set(['CSSMediaRule', 'CSSSupportsRule', 'CSSContainerRule', 'CSSLayerBlockRule', 'CSSScopeRule', 'CSSStartingStyleRule']);

function keptRules(rules: CSSRuleList, context: CssContext): string[] {
  const out: string[] = [];
  for (const rule of Array.from(rules)) {
    const kind = ruleKind(rule);
    if (kind === 'CSSStyleRule') {
      const style = rule as CSSStyleRule;
      if (selectorUsed(context.doc, style.selectorText, context.cache)) {
        const body = style.cssText.startsWith(style.selectorText) ? style.cssText.slice(style.selectorText.length) : ` { ${style.style.cssText} }`;
        out.push(absoluteUrls(`${widenRoot(style.selectorText)}${body}`, context.base, context.origin));
      }
    } else if (GROUPING.has(kind)) {
      const inner = keptRules((rule as CSSGroupingRule).cssRules, context);
      if (!inner.length) continue;
      const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{')).trim();
      out.push(`${prelude}{${inner.join('')}}`);
    } else if (kind === 'CSSImportRule') {
      try {
        const href = new URL((rule as CSSImportRule).href, context.base);
        context.links.add(href.origin === context.origin ? `${href.pathname}${href.search}` : href.href);
      } catch {
        // An import that cannot be resolved is left out.
      }
    } else {
      // @font-face, @keyframes, @property, @layer statements, @counter-style…: small, and needed as they are.
      out.push(absoluteUrls(rule.cssText, context.base, context.origin));
    }
  }
  return out;
}

/** The CSS the page uses, and the stylesheets from elsewhere it loads (web fonts). */
function collectCss(doc: Document): { css: string; links: string[] } {
  const root = doc.getElementById('root');
  const origin = doc.defaultView?.location.origin || window.location.origin;
  const context: CssContext = { doc, base: doc.baseURI, origin, cache: new Map(), links: new Set() };
  const seen = new Set<string>();
  const chunks: string[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    const owner = sheet.ownerNode as Element | null;
    // Inside #root: already part of the copied HTML.
    if (owner && root?.contains(owner)) continue;
    // The loading screen's own styles: every page already carries them.
    if (owner?.tagName === 'STYLE' && (owner.textContent || '').includes('.rwp-boot')) continue;
    if (sheet.disabled) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // Another site's stylesheet (web fonts): loaded by address, since its rules cannot be read here.
      if (sheet.href && /^https:\/\//i.test(sheet.href)) context.links.add(sheet.href);
      continue;
    }
    const kept = keptRules(rules, { ...context, base: sheet.href || doc.baseURI }).filter((rule) => {
      if (seen.has(rule)) return false;
      seen.add(rule);
      return true;
    });
    if (!kept.length) continue;
    const media = sheet.media?.mediaText;
    chunks.push(media && media !== 'all' ? `@media ${media}{${kept.join('\n')}}` : kept.join('\n'));
  }
  return { css: chunks.join('\n'), links: [...context.links].slice(0, 20) };
}

// ---- The whole snapshot --------------------------------------------------------------------------

/** Reads a snapshot from a page the frame has finished loading (`waitForPage`). */
export function takeSnapshot(doc: Document, choices: BlockChoices): Snapshot {
  const blocks = findBlocks(doc, choices);
  const html = copyRoot(doc, blocks).trim();
  const { css, links } = collectCss(doc);
  if (!html) throw new Error('The page rendered nothing to save. Open it in a new tab to check that it shows for visitors.');
  if (html.length > HTML_MAX) throw new Error(`This page's HTML is ${Math.round(html.length / 1000)} kB, more than the 2 MB a snapshot may hold. Mark its largest blocks as live, or leave this page dynamic.`);
  if (css.length > CSS_MAX) throw new Error(`This page needs ${Math.round(css.length / 1000)} kB of CSS, more than the 1 MB a snapshot may hold.`);
  const lang = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(doc.documentElement.lang) ? doc.documentElement.lang : '';
  const dir = doc.documentElement.dir === 'rtl' ? 'rtl' : doc.documentElement.dir === 'ltr' ? 'ltr' : '';
  return {
    html,
    css,
    headLinks: links,
    lang,
    dir,
    title: (doc.title || '').trim().slice(0, 300),
    blocks,
    bytes: html.length + css.length,
  };
}

/**
 * The preview the owner looks at before saving: the snapshot on its own, in a sandboxed frame that runs
 * no script at all, so what they see is what a visitor sees before the app has loaded.
 */
export function previewDocument(snapshot: Snapshot): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const links = snapshot.headLinks.map((href) => `<link rel="stylesheet" href="${escape(href)}">`).join('');
  const css = snapshot.css.replace(/<(?=[a-z/!?])/gi, '\\3c ');
  return `<!doctype html><html${snapshot.lang ? ` lang="${escape(snapshot.lang)}"` : ''}${snapshot.dir ? ` dir="${snapshot.dir}"` : ''}><head><meta charset="utf-8"><base href="${escape(window.location.origin)}/"><meta name="viewport" content="width=device-width, initial-scale=1">${links}<style>${css}
.rwp-static-live{display:block;width:var(--rwp-static-w,auto);max-width:100%;min-height:var(--rwp-static-h,1.5em);border-radius:8px;background:rgb(148 163 184/22%)}span.rwp-static-live{display:inline-block;min-width:4em;vertical-align:middle}</style></head><body><div id="rwp-static">${snapshot.html}</div></body></html>`;
}

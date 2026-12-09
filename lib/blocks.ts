/**
 * Which blocks of a static page load live, and which the plugin suggests.
 *
 * Every block found on a page (a page builder widget, a header/footer block, a shortcode) gets a kind:
 *
 * - `personal`: what one visitor sees and another must not (cart, account, sign-in, checkout). Always
 *   live, and the owner cannot change that: the snapshot is the same file for everyone.
 * - `interactive`: forms and buttons that only work once the app is running. Suggested live.
 * - `changing`: content that moves on its own (latest posts, prices, stock, release numbers). Suggested
 *   to stay in the snapshot: the app replaces the whole page a moment after it appears, so the visitor
 *   sees the snapshot's value first and the current one right after.
 * - `static`: everything else.
 *
 * A plugin can classify its own blocks with the `rwp_static_pages_block_kind` filter
 * (`(kind, { source, type }) => kind`). It may make a block more careful, never less: a block that is
 * `personal` here stays personal whatever a filter answers.
 */
import { applyFilters } from '../../../src/lib/plugin-api';

export type BlockSource = 'builder' | 'theme' | 'shortcode';
export type BlockKind = 'personal' | 'interactive' | 'changing' | 'static';
export type BlockChoice = 'live' | 'static';
export type BlockChoices = Record<string, BlockChoice>;

const PERSONAL: Record<BlockSource, string[]> = {
  builder: ['shop-cart', 'shop-checkout', 'shop-my-account', 'shop-menu-cart', 'shop-notices', 'account-form', 'login', 'shop-make-offer', 'shop-price-alert'],
  theme: ['header-actions', 'login', 'comment-form'],
  shortcode: [
    'rwp_login', 'rwp_login_form', 'rwp_register_form', 'rwp_lost_password_form', 'rwp_user_dashboard', 'rwp_user_profile',
    'rwp_cart_link', 'rwp_chat_box', 'rwp_inline_chat', 'react_wp_installer', 'react_wp_auto_installer', 'react_wp_updater',
    'rwp_ai_factory', 'rwp_make_offer', 'rwp_price_alert',
  ],
};

const INTERACTIVE: Record<BlockSource, string[]> = {
  builder: ['form', 'search', 'paypal-button', 'stripe-button', 'shop-add-to-cart', 'shop-custom-add-to-cart', 'post-comments', 'facebook-comments', 'taxonomy-filter', 'shop-product-qa'],
  theme: ['search'],
  shortcode: ['rwp_add_to_cart', 'rwp_product_qa', 'rwp_marketplace', 'rwp_developer_store'],
};

const CHANGING: Record<BlockSource, string[]> = {
  builder: [
    'posts', 'posts-slider', 'loop-grid', 'loop-carousel', 'archive-posts', 'popular-content', 'engagement-bar', 'reviews',
    'wp-calendar', 'wp-archives', 'shop-products', 'shop-archive-products', 'shop-product-price', 'shop-product-stock',
    'shop-product-rating', 'shop-upsells', 'shop-product-related', 'shop-frequently-bought', 'countdown',
  ],
  theme: ['recent-posts', 'posts-feed', 'comments-list', 'categories', 'posts-pagination'],
  shortcode: ['rwp_latest_release', 'rwp_active_installs', 'rwp_products', 'rwp_frequently_bought'],
};

/** A name that says it is about one visitor, from any plugin: treated as personal even if no list knows it. */
const PERSONAL_NAME = /(?:^|[-_])(?:cart|checkout|account|login|logout|register|signup|sign-in|profile|dashboard|password|wishlist|orders?|inbox|notifications?)(?:$|[-_])/i;
const CHANGING_NAME = /(?:^|[-_])(?:latest|recent|release|releases|installs|stock)(?:$|[-_\d])/i;

const RANK: Record<BlockKind, number> = { static: 0, changing: 1, interactive: 2, personal: 3 };

/** The kind of one block: the built-in lists, then any plugin's filter (which may only raise it). */
export function blockKind(source: BlockSource, type: string): BlockKind {
  const name = String(type || '');
  let kind: BlockKind = 'static';
  if (PERSONAL[source].includes(name) || PERSONAL_NAME.test(name)) kind = 'personal';
  else if (INTERACTIVE[source].includes(name)) kind = 'interactive';
  else if (CHANGING[source].includes(name) || CHANGING_NAME.test(name)) kind = 'changing';
  let filtered: unknown = kind;
  try {
    filtered = applyFilters('rwp_static_pages_block_kind', kind, { source, type: name });
  } catch {
    filtered = kind;
  }
  const next = typeof filtered === 'string' && filtered in RANK ? filtered as BlockKind : kind;
  return RANK[next] > RANK[kind] ? next : kind;
}

/** Whether the plugin suggests loading a block of this kind live. */
export const suggestedLive = (kind: BlockKind): boolean => kind === 'personal' || kind === 'interactive';

/** Whether a block loads live, given the owner's choices: personal always; otherwise the choice, else the suggestion. */
export function isLive(key: string, kind: BlockKind, choices: BlockChoices): boolean {
  if (kind === 'personal') return true;
  const choice = choices[key];
  return choice ? choice === 'live' : suggestedLive(kind);
}

export const KIND_TEXT: Record<BlockKind, { label: string; hint: string }> = {
  personal: { label: 'Personal — always live', hint: 'Shows something about the visitor (cart, account, sign-in). It is never saved in the snapshot.' },
  interactive: { label: 'Interactive — suggested live', hint: 'A form or button that works only once the page has loaded. A placeholder holds its place until then.' },
  changing: { label: 'Changes often — suggested in the snapshot', hint: 'Shown as it was when the snapshot was taken, then updated a moment later when the page has loaded.' },
  static: { label: 'Static', hint: 'The same for every visitor. Saved in the snapshot.' },
};

/** A readable name for a block type: `shop-product-price` → "Shop product price". */
export const typeLabel = (type: string): string => {
  const words = String(type || '').replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Block';
};

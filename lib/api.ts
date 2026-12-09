/**
 * Reading and writing `public.rwp_static_pages`, and the plugin's two server routes.
 *
 * Writing needs manage_options, which RLS enforces. An UPDATE or DELETE that RLS refuses returns no error
 * and changes no rows, so every write here asks for the row back and reports the real reason when nothing
 * came back.
 */
import { describeDbError, getOption, getSupabaseClient } from '../../../src/lib/db';
import type { BlockChoices } from './blocks';
import type { Snapshot } from './capture';

const TABLE = 'rwp_static_pages';
const REFUSED = 'The database refused the change. Static pages can be changed only by an administrator (the “Manage settings” capability).';

const describe = (error: unknown, fallback: string): string => {
  const code = (error as { code?: string } | null)?.code;
  if (code === '42P01' || code === 'PGRST205') {
    return 'The rwp_static_pages table does not exist yet. Deactivate and activate RWP Static Pages under Plugins to install it.';
  }
  return `${fallback} ${describeDbError(error)}`;
};

export interface SitePage {
  id: number;
  title: string;
  slug: string;
  updated_at: string;
  /** `/` for the homepage, `/<slug>` otherwise. */
  path: string;
  home: boolean;
}

export interface StaticPageRow {
  path: string;
  page_id: number | null;
  enabled: boolean;
  choices: BlockChoices;
  title: string;
  bytes: number;
  page_updated_at: string | null;
  captured_at: string;
}

/** Published pages (not posts, not site templates), the homepage first. */
export async function listSitePages(): Promise<SitePage[]> {
  const [{ data, error }, homeId] = await Promise.all([
    getSupabaseClient()
      .from('pages')
      .select('id,title,slug,updated_at,is_post,is_site_template,status')
      .eq('status', 'published')
      .eq('is_post', false)
      .order('title', { ascending: true })
      .limit(500),
    getOption<unknown>('home_page_id', null).catch(() => null),
  ]);
  if (error) throw new Error(describe(error, 'Could not load the pages:'));
  const home = homeId === null || homeId === undefined || homeId === '' ? null : Number(homeId);
  const pages = ((data || []) as Array<Record<string, unknown>>)
    .filter((row) => !row.is_site_template && typeof row.slug === 'string' && row.slug)
    .map((row) => {
      const id = Number(row.id);
      const isHome = home !== null && id === home;
      return { id, title: String(row.title || row.slug), slug: String(row.slug), updated_at: String(row.updated_at || ''), path: isHome ? '/' : `/${row.slug}`, home: isHome };
    });
  return pages.sort((a, b) => Number(b.home) - Number(a.home));
}

/** Every saved snapshot, without its HTML and CSS (the list does not need them). */
export async function listStaticPages(): Promise<StaticPageRow[]> {
  const { data, error } = await getSupabaseClient()
    .from(TABLE)
    .select('path,page_id,enabled,choices,title,bytes,page_updated_at,captured_at')
    .order('path', { ascending: true });
  if (error) throw new Error(describe(error, 'Could not load the static pages:'));
  return ((data || []) as Array<Record<string, unknown>>).map((row) => ({
    path: String(row.path),
    page_id: row.page_id === null || row.page_id === undefined ? null : Number(row.page_id),
    enabled: row.enabled !== false,
    choices: (row.choices && typeof row.choices === 'object' && !Array.isArray(row.choices) ? row.choices : {}) as BlockChoices,
    title: String(row.title || ''),
    bytes: Number(row.bytes) || 0,
    page_updated_at: row.page_updated_at ? String(row.page_updated_at) : null,
    captured_at: String(row.captured_at || ''),
  }));
}

/** Saves a snapshot (new, or over the old one for the same address) and serves it from the next build. */
export async function saveStaticPage(page: SitePage, snapshot: Snapshot, choices: BlockChoices): Promise<void> {
  const row = {
    path: page.path,
    page_id: page.id,
    enabled: true,
    choices,
    html: snapshot.html,
    css: snapshot.css,
    head_links: snapshot.headLinks,
    lang: snapshot.lang,
    dir: snapshot.dir,
    title: snapshot.title,
    bytes: snapshot.bytes,
    page_updated_at: page.updated_at || null,
  };
  const { data, error } = await getSupabaseClient().from(TABLE).upsert(row, { onConflict: 'path' }).select('path');
  if (error) throw new Error(describe(error, 'The snapshot was not saved:'));
  if (!Array.isArray(data) || !data.length) throw new Error(REFUSED);
}

export async function setStaticPageEnabled(path: string, enabled: boolean): Promise<void> {
  const { data, error } = await getSupabaseClient().from(TABLE).update({ enabled }).eq('path', path).select('path');
  if (error) throw new Error(describe(error, 'The change was not saved:'));
  if (!Array.isArray(data) || !data.length) throw new Error(REFUSED);
}

export async function deleteStaticPage(path: string): Promise<void> {
  const { data, error } = await getSupabaseClient().from(TABLE).delete().eq('path', path).select('path');
  if (error) throw new Error(describe(error, 'The snapshot was not removed:'));
  if (!Array.isArray(data) || !data.length) throw new Error(REFUSED);
}

// ---- Server routes (plugins/rwp-static-pages/server.mjs) -----------------------------------------

export interface PublishStatus {
  /** A deploy hook is saved (Settings → Integrations → Deployments, or VERCEL_DEPLOY_HOOK_URL). */
  deployHook: boolean;
  /** This answer came from a Vercel deployment. */
  vercel: boolean;
}

async function call<T>(route: string, method: 'GET' | 'POST'): Promise<T> {
  const { data } = await getSupabaseClient().auth.getSession();
  const response = await fetch(`/api/plugins/rwp-static-pages/${route}`, {
    method,
    headers: { Authorization: `Bearer ${data.session?.access_token || ''}`, Accept: 'application/json' },
  });
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || `The server answered HTTP ${response.status}.`);
  return body;
}

/** null when there is no server to ask (`npm run dev` without its API, or a static host). */
export const fetchPublishStatus = (): Promise<PublishStatus | null> => call<PublishStatus>('status', 'GET').catch(() => null);

export const requestRebuild = () => call<{ triggered: boolean; message: string }>('rebuild', 'POST');

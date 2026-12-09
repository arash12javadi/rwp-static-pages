import { useCallback, useEffect, useMemo, useState } from 'react';
import type { RwpAdminPageProps } from '../../../src/lib/plugin-api';
import { accountPageByPath } from '../../../src/lib/account';
import {
  deleteStaticPage, fetchPublishStatus, listSitePages, listStaticPages, requestRebuild, saveStaticPage, setStaticPageEnabled,
  type PublishStatus, type SitePage, type StaticPageRow,
} from '../lib/api';
import { captureUrl, takeSnapshot, waitForPage } from '../lib/capture';
import CaptureDialog from './CaptureDialog';
import styles from '../staticPages.module.css';

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);
const when = (value: string | null) => (value ? new Date(value).toLocaleString() : '');

/** Pages that show each visitor their own account, cart or orders: never static. */
const PERSONAL_SLUG = /^(?:cart|basket|checkout|my-account|account|login|log-in|signin|sign-in|register|signup|sign-up|lost-password|reset-password|profile|dashboard|wishlist|orders?|order-received|thank-you)$/i;

type Suggestion = { kind: 'suggested' | 'neutral' | 'blocked'; text: string };

function suggestionFor(page: SitePage): Suggestion {
  if (page.home) return { kind: 'suggested', text: 'Suggested — your homepage, where most first visits start.' };
  if (PERSONAL_SLUG.test(page.slug) || accountPageByPath(page.path)) {
    return { kind: 'blocked', text: 'Not suitable — it shows each visitor their own account, cart or orders.' };
  }
  return { kind: 'neutral', text: 'Can be static. Worth it for pages many visitors open first.' };
}

/** A page edited after its snapshot was taken: the snapshot shows the old version until it is retaken. */
const outdated = (page: SitePage | undefined, row: StaticPageRow) => Boolean(
  page && row.page_updated_at && page.updated_at && Date.parse(page.updated_at) > Date.parse(row.page_updated_at) + 1000,
);

export default function StaticPagesAdmin({ navigate }: RwpAdminPageProps) {
  const [pages, setPages] = useState<SitePage[] | null>(null);
  const [rows, setRows] = useState<StaticPageRow[]>([]);
  const [status, setStatus] = useState<PublishStatus | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [capturing, setCapturing] = useState<SitePage | null>(null);
  const [unsaved, setUnsaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const [sitePages, staticRows] = await Promise.all([listSitePages(), listStaticPages()]);
      setPages(sitePages);
      setRows(staticRows);
      setError('');
    } catch (loadError) {
      setPages((current) => current || []);
      setError(errorText(loadError, 'Could not load the pages.'));
    }
  }, []);

  useEffect(() => {
    void load();
    void fetchPublishStatus().then(setStatus);
  }, [load]);

  const rowFor = useMemo(() => new Map(rows.map((row) => [row.path, row])), [rows]);
  const pageFor = useMemo(() => new Map((pages || []).map((page) => [page.path, page])), [pages]);
  const enabledCount = rows.filter((row) => row.enabled).length;
  // A snapshot whose page is gone or no longer published (or whose address changed) is listed on its own.
  const orphans = rows.filter((row) => !pageFor.has(row.path));

  const run = async (label: string, action: () => Promise<void>, done: string) => {
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(done);
      await load();
    } catch (actionError) {
      setError(errorText(actionError, 'That did not work.'));
    } finally {
      setBusy('');
    }
  };

  /** Retakes every enabled snapshot with its saved choices, one page at a time, without asking. */
  const retakeAll = () => run('retake', async () => {
    const targets = rows.filter((row) => row.enabled && pageFor.has(row.path));
    if (!targets.length) throw new Error('There are no static pages to retake.');
    const frame = document.createElement('iframe');
    frame.className = styles.hiddenFrame;
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    document.body.append(frame);
    const failed: string[] = [];
    try {
      for (const [index, row] of targets.entries()) {
        const page = pageFor.get(row.path) as SitePage;
        setNotice(`Retaking ${index + 1} of ${targets.length}: ${page.title}…`);
        try {
          const previous = frame.contentDocument;
          frame.src = captureUrl(page.path);
          const snapshot = takeSnapshot(await waitForPage(frame, undefined, previous), row.choices);
          await saveStaticPage(page, snapshot, row.choices);
        } catch (retakeError) {
          failed.push(`${page.title}: ${errorText(retakeError, 'failed')}`);
        }
      }
    } finally {
      frame.remove();
    }
    setUnsaved(true);
    if (failed.length) throw new Error(`Some pages were not retaken. ${failed.join(' ')}`);
  }, 'Every static page has a new snapshot. Publish to send them to visitors.');

  const publish = () => run('publish', async () => {
    const result = await requestRebuild();
    setUnsaved(false);
    setNotice(result.message);
  }, 'A new build has started. The static pages go live when it finishes, usually in a few minutes.');

  if (!pages) return <div className={styles.wrap} role="status">Loading…</div>;

  return (
    <div className={styles.wrap}>
      <h1 className={styles.title}>Static Pages</h1>
      <p className={styles.subtitle}>
        Choose pages that should open instantly on a visitor&apos;s first visit. Each one is saved as a finished page (HTML and its CSS)
        that shows before the site has loaded; the site then takes over in the same place. Parts that differ per visitor — the cart,
        the account menu, sign-in — always load live, in their own place.
      </p>

      {error && <div className={styles.error} role="alert">{error}</div>}
      {notice && <div className={styles.notice} role="status">{notice}</div>}

      <section className={styles.panel} aria-labelledby="sp-how">
        <h2 id="sp-how" className={styles.panelTitle}>How it works</h2>
        <ol className={styles.steps}>
          <li><strong>Take a snapshot</strong> of a page. It is loaded as a visitor who is not signed in sees it.</li>
          <li><strong>Check the blocks.</strong> The plugin suggests which load live; tick or untick the others. Personal blocks are always live.</li>
          <li><strong>Save, then publish.</strong> Visitors get the snapshot from the next build of the site.</li>
        </ol>
        <p className={styles.muted}>
          A snapshot does not follow later edits. After you change a page, its header or footer, the theme or a menu, retake the
          snapshot and publish again — the list below marks pages edited since their snapshot.
        </p>
      </section>

      <section className={styles.panel} aria-labelledby="sp-pages">
        <h2 id="sp-pages" className={styles.panelTitle}>Pages</h2>
        {!pages.length && <p className={styles.muted}>There are no published pages yet.</p>}
        {pages.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr><th scope="col">Page</th><th scope="col">Suggestion</th><th scope="col">Snapshot</th><th scope="col">Actions</th></tr>
              </thead>
              <tbody>
                {pages.map((page) => {
                  const row = rowFor.get(page.path);
                  const suggestion = suggestionFor(page);
                  const blocked = suggestion.kind === 'blocked';
                  const old = row ? outdated(page, row) : false;
                  return (
                    <tr key={page.id}>
                      <td>
                        <div className={styles.pageTitle}>{page.title}</div>
                        <div className={styles.path}>{page.path}</div>
                      </td>
                      <td>
                        <span className={`${styles.badge} ${suggestion.kind === 'suggested' ? styles.badgeSuggested : blocked ? styles.badgeBlocked : styles.badgeNeutral}`}>
                          {suggestion.kind === 'suggested' ? 'Suggested' : blocked ? 'Not suitable' : 'Optional'}
                        </span>
                        <p className={styles.muted}>{suggestion.text}</p>
                      </td>
                      <td>
                        {!row && <span className={styles.muted}>No snapshot</span>}
                        {row && (
                          <>
                            <span className={`${styles.badge} ${row.enabled ? styles.badgeLive : styles.badgeNeutral}`}>{row.enabled ? 'Static' : 'Paused'}</span>
                            {old && <> <span className={`${styles.badge} ${styles.badgeWarn}`}>Page edited since</span></>}
                            <p className={styles.muted}>Taken {when(row.captured_at)} · {Math.round(row.bytes / 1000)} kB</p>
                          </>
                        )}
                      </td>
                      <td>
                        <div className={styles.actionsCell}>
                          <button type="button" className={row ? styles.secondary : styles.primary} disabled={blocked || Boolean(busy)}
                            onClick={() => setCapturing(page)}>
                            {row ? 'Retake snapshot' : 'Make static'}
                          </button>
                          {row && (
                            <button type="button" className={styles.secondary} disabled={Boolean(busy)}
                              onClick={() => { setUnsaved(true); void run('toggle', () => setStaticPageEnabled(row.path, !row.enabled), row.enabled ? `${page.title} is paused: it loads the ordinary way after the next publish.` : `${page.title} is static again from the next publish.`); }}>
                              {row.enabled ? 'Pause' : 'Resume'}
                            </button>
                          )}
                          {row && (
                            <button type="button" className={styles.danger} disabled={Boolean(busy)}
                              onClick={() => {
                                if (!window.confirm(`Remove the snapshot of “${page.title}”? The page itself is not changed; it loads the ordinary way after the next publish.`)) return;
                                setUnsaved(true);
                                void run('remove', () => deleteStaticPage(row.path), `The snapshot of ${page.title} was removed.`);
                              }}>
                              Remove
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {orphans.length > 0 && (
          <div className={styles.warning} role="status">
            <p style={{ margin: 0 }}>
              These snapshots belong to pages that are no longer published at the same address: {orphans.map((row) => row.path).join(', ')}.
              They are still served until you remove them.
            </p>
            <div className={styles.buttonRow}>
              {orphans.map((row) => (
                <button key={row.path} type="button" className={styles.danger} disabled={Boolean(busy)}
                  onClick={() => { setUnsaved(true); void run('remove', () => deleteStaticPage(row.path), `The snapshot for ${row.path} was removed.`); }}>
                  Remove {row.path}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className={styles.panel} aria-labelledby="sp-publish">
        <h2 id="sp-publish" className={styles.panelTitle}>Publish</h2>
        <p className={styles.muted}>
          {enabledCount === 1 ? '1 page is static.' : `${enabledCount} pages are static.`} Saved snapshots reach visitors with the next build of the site.
          {unsaved ? ' You have changes that are not published yet.' : ''}
        </p>
        {status?.deployHook && (
          <div className={styles.buttonRow}>
            <button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => void publish()}>
              {busy === 'publish' ? 'Starting a build…' : 'Publish now'}
            </button>
            <span className={styles.muted}>Starts a new build with the deploy hook saved under Settings → Integrations.</span>
          </div>
        )}
        {!status?.deployHook && (
          <div className={styles.muted}>
            <p style={{ margin: '4px 0' }}>To publish:</p>
            <ul style={{ margin: 0, paddingInlineStart: 20 }}>
              <li>On Vercel: open the project&apos;s <strong>Deployments</strong>, choose the latest one, then <strong>Redeploy</strong>. To publish from this screen instead, save a deploy hook under Settings → Integrations → Deployments.</li>
              <li>On your own server: run <code>npm start</code> again (or <code>npm run build</code>, then restart the server).</li>
            </ul>
            <div className={styles.buttonRow}>
              <button type="button" className={styles.secondary} onClick={() => navigate('settings', 'integrations')}>Open Settings → Integrations</button>
            </div>
          </div>
        )}
        <div className={styles.buttonRow}>
          <button type="button" className={styles.secondary} disabled={Boolean(busy) || !enabledCount} onClick={() => void retakeAll()}>
            {busy === 'retake' ? 'Retaking…' : 'Retake all snapshots'}
          </button>
          <span className={styles.muted}>Use after changing the header, footer, theme or menus. Each page keeps its block choices.</span>
        </div>
      </section>

      <section className={styles.panel} aria-labelledby="sp-limits">
        <h2 id="sp-limits" className={styles.panelTitle}>Good to know</h2>
        <ul className={styles.steps}>
          <li>Signed-in visitors, and visitors who chose another language, get the page the ordinary way: the snapshot is for first visits.</li>
          <li>Links work at once. Buttons, forms and menus that open respond when the site has loaded, usually a second or two later.</li>
          <li>Works on Vercel and on this site&apos;s own Node server, with a Supabase database. A page may hold up to 2 MB of HTML and 1 MB of CSS.</li>
        </ul>
      </section>

      {capturing && (
        <CaptureDialog
          page={capturing}
          choices={rowFor.get(capturing.path)?.choices || {}}
          onClose={() => setCapturing(null)}
          onSaved={() => {
            const title = capturing.title;
            setCapturing(null);
            setUnsaved(true);
            setNotice(`The snapshot of ${title} is saved. Publish to send it to visitors.`);
            void load();
          }}
        />
      )}
    </div>
  );
}

# RWP Static Pages

Makes chosen pages open instantly on a visitor's first visit. Each chosen page is saved as a finished copy (its HTML and the CSS it uses) that the browser shows straight away, before the site's JavaScript has loaded. When the site has loaded, it takes over in the same place and the copy is removed. Parts that differ per visitor (the cart, the account menu, sign-in, comment forms) always load live, in their own place: only that part waits, not the whole page.

Free. Works on **Vercel** and on the site's own **Node server** (`npm start`), with a **Supabase** database.

## Turn it on

1. Activate **RWP Static Pages** under **Plugins**. This creates its table (`rwp_static_pages`).
2. Open **Static Pages** in the admin menu (needs `manage_options`).

## Make a page static

1. Press **Make static** next to a page. The homepage is marked *Suggested*; cart, checkout, account and sign-in pages are marked *Not suitable* and cannot be chosen.
2. A window loads the page **as a visitor who is not signed in sees it** and lists its blocks:
   - **Personal** (account links, cart, sign-in, comment form, checkout): always live, cannot be unticked.
   - **Interactive** (forms, search, sliders, tabs, maps): suggested live.
   - **Changing** (latest posts, latest release, comments, stock): suggested static. The copy shows the value at the time it was taken, and the live value replaces it as soon as the site has loaded.
   - **Static**: everything else.
   Tick or untick any block that is not personal, then press **Retake snapshot** to apply.
3. Check the preview (grey boxes are live blocks) and the size, then press **Save snapshot**.
4. **Publish.** Snapshots reach visitors with the next build of the site:
   - With a deploy hook saved under **Settings → Integrations → Deployments**, press **Publish now**.
   - Otherwise on Vercel: open the project's **Deployments**, choose the latest, **Redeploy**.
   - On your own server: run `npm start` again (or `npm run build`, then restart the server).

## Keeping it current

A snapshot does not follow later edits. The list marks pages **edited since** their snapshot. After changing the header, footer, theme or menus, press **Retake all snapshots** (each page keeps its block choices), then publish.

- **Pause** keeps the snapshot but serves the page the ordinary way from the next publish; **Resume** brings it back.
- **Remove** deletes the snapshot. The page itself is never changed.
- A snapshot whose page was unpublished or moved is listed separately with its own **Remove** button; it is still served until removed.
- Deactivating the plugin keeps the snapshots, but the next build writes none. Uninstalling with *wipe data* drops the table.

## Who gets the copy

Only first visits that would see exactly the same page:

- **Signed-in visitors** (a stored session) get the page the ordinary way, so nobody ever sees another person's view.
- Visitors who chose **another language** than the snapshot's get the page the ordinary way.
- Visitors **without JavaScript**, and search engines, see the copy's content.
- If the site has drawn the page but has not taken over 20 seconds after loading, it takes over then. If the site never loads (a script blocked or failing), the copy stays.

Links in the copy work at once. Buttons, menus that open and forms respond once the site has loaded, usually a second or two later.

## Limits

- Supabase only: the build reads the snapshots with the publishable key. Other databases build without static pages.
- **Cloudflare Pages is not supported**: its fallback would answer unknown addresses with the homepage file. The copy then steps aside, but search engines would see the homepage's content at other addresses.
- Up to 200 static pages; per page at most 2 MB of HTML and 1 MB of CSS.
- Not for `/admin`, `/builder`, `/api`, `/assets`, `/auth`, `/uploads`, sign-in and account pages, cart and checkout.
- The copy is taken at 1280 px wide. Its CSS keeps the site's media queries, so phones get the phone layout, but a block whose content is chosen by script for small screens shows the desktop choice until the site takes over.

## Security

- The page is loaded for its snapshot with no session (`?rwp_static_capture=1`: the database client starts without the stored session, and no analytics or consent scripts run), so nothing only an administrator can see ends up in a page every visitor gets.
- The copy is cleaned before it is saved: no scripts, event handlers, `javascript:` links, frames other than https, dialogs, floating widgets or password values. The build checks again and skips a snapshot that fails, with the reason in the build log.
- Only `manage_options` can write the table; visitors can read only enabled rows. **Publish now** needs `manage_options` and uses the deploy hook on the server; the hook is never sent to the browser. The plugin's integration grant is limited to that hook (`server/pluginIntegrationAccess.mjs`).

## For developers

- Server half (core): `server/staticPages.mjs` (address rules, checks, composing the page, writing `dist/<path>/index.html` and `dist/__shell.html` at build). Client half (core): `src/lib/staticSnapshot.ts` (the hand-over and the capture flag). `vercel.json` answers non-file addresses with `/__shell.html`, so only the homepage's address gets `index.html`.
- Plugin: `lib/capture.ts` (wait for the page, find blocks, clean the copy, collect the CSS it uses), `lib/blocks.ts` (block kinds), `lib/api.ts`, `server.mjs` (`GET /api/plugins/rwp-static-pages/status`, `POST …/rebuild`), `admin/`.
- Blocks are found by the `rwpb-widget rwpb-n-<id>` classes (page builder), `data-rwpt-block` and `data-rwpt-type` (theme blocks) and `data-rwp-sc-name` (shortcodes). The filter `rwp_static_pages_block_kind(kind, { source, type })` lets a plugin mark its own block `personal`, `interactive` or `changing`; it can only raise a kind, never lower one.
- The server module never reads `process.env` (the package scan refuses a plugin that does): the deploy hook and whether this is Vercel come from core `readPluginDeployment`. It needs a core release that has that function.
- Tests: `tests/staticPages.test.mjs`.

import { lazy, Suspense } from 'react';
import { defineRwpPlugin, type RwpAdminPageProps } from '../../src/lib/plugin-api';
import manifest from './manifest.json';

/**
 * RWP Static Pages.
 *
 * Chosen pages are served as finished HTML, so a visitor's first view does not wait for the app. The
 * pieces: this plugin's admin screen takes each page's snapshot in the administrator's browser and saves
 * it (`lib/capture.ts`, `lib/api.ts`); the build writes the saved snapshots as files
 * (`server/staticPages.mjs`, run from `vite.config.js`); and core hands a static page over to the app
 * when it is ready (`src/lib/staticSnapshot.ts`).
 *
 * Nothing here runs for visitors: the snapshot already is the page, and the hand-over is core's. A
 * static page that a build already wrote keeps working if this plugin is deactivated; the next build
 * writes none while the plugin is inactive (`server/staticPages.mjs` checks `rwp_active_plugins`).
 * Deactivating keeps the saved snapshots; "Remove" on the screen, or uninstalling with "wipe data",
 * deletes them.
 *
 * The admin screen is a separate chunk, so a visitor downloads only this file.
 */

const StaticPagesAdmin = lazy(() => import('./admin/StaticPagesAdmin'));

const loading = <div style={{ padding: 40, font: '500 15px system-ui', color: '#475569' }} role="status">Loading…</div>;

function AdminScreen(props: RwpAdminPageProps) {
  return <Suspense fallback={loading}><StaticPagesAdmin {...props} /></Suspense>;
}

export const staticPagesCleanup = defineRwpPlugin(manifest, ({ admin }) => admin.registerPage({
  id: 'rwp-static-pages',
  label: 'Static Pages',
  icon: '⚡',
  // A snapshot is HTML every visitor receives: the site owner's capability, as the database requires.
  capability: 'manage_options',
  component: AdminScreen,
}));

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    staticPagesCleanup();
  });
}

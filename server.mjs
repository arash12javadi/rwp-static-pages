/**
 * Server routes for rwp-static-pages, served at /api/plugins/rwp-static-pages/<route> by server.mjs
 * (self-hosted) and api/plugins.ts (Vercel). Registered in server/plugins.mjs.
 *
 * The snapshots never come through here: the browser writes them straight to `rwp_static_pages`, where
 * row level security decides, and the build reads them (server/staticPages.mjs). These two routes exist
 * because a saved snapshot reaches visitors only after the next build, and the deploy hook that starts one
 * must not leave the server. The hook is read per request and never returned.
 */
import { DEPLOY_CONFIG_KEY, deployHookFrom } from '../../server/integrationConfig.mjs';
import { authorizeSettingsManager } from '../../server/integrationSettings.mjs';
import { triggerDeployHook } from '../../server/pluginInstaller.mjs';
import { readPluginIntegrationRows } from '../../server/pluginIntegrationAccess.mjs';

const PLUGIN_ID = 'rwp-static-pages';
const str = (value) => (typeof value === 'string' ? value.trim() : '');

const refuse = (status, error) => ({ status, body: { ok: false, error } });

/** Only an administrator (manage_options) may see whether a hook exists or spend a build. */
async function allowed(ctx) {
  const permission = await authorizeSettingsManager(str(ctx?.supabase?.url), str(ctx?.supabase?.publishableKey), str(ctx?.bearerToken));
  return permission.ok ? null : refuse(permission.status || 403, permission.error || 'Only an administrator can publish static pages.');
}

/** The deploy hook from Settings → Integrations → Deployments; `triggerDeployHook` falls back to VERCEL_DEPLOY_HOOK_URL. */
async function savedHook(ctx) {
  const rows = await readPluginIntegrationRows(PLUGIN_ID, [DEPLOY_CONFIG_KEY], {
    supabaseUrl: str(ctx?.supabase?.url),
    supabaseKey: str(ctx?.supabase?.secretKey),
    env: process.env || {},
  });
  return deployHookFrom(rows.settings?.[DEPLOY_CONFIG_KEY]);
}

export default {
  id: PLUGIN_ID,
  routes: {
    /** Whether "Publish now" can start a build here. Presence only — never the hook. */
    'GET status': async (ctx) => {
      const refused = await allowed(ctx);
      if (refused) return refused;
      const hook = await savedHook(ctx).catch(() => '');
      return {
        status: 200,
        body: { ok: true, deployHook: Boolean(hook || str(process.env.VERCEL_DEPLOY_HOOK_URL)), vercel: Boolean(process.env.VERCEL) },
      };
    },

    /** Starts a build, which writes the saved snapshots as static pages. */
    'POST rebuild': async (ctx) => {
      const refused = await allowed(ctx);
      if (refused) return refused;
      const result = await triggerDeployHook(await savedHook(ctx).catch(() => ''));
      if (!result.configured) {
        return refuse(409, 'No deploy hook is saved. Add one under Settings → Integrations → Deployments (on Vercel: Project → Settings → Git → Deploy Hooks), or redeploy the site yourself.');
      }
      if (!result.triggered) return refuse(502, result.error || 'The deploy hook did not start a build.');
      return {
        status: 200,
        body: { ok: true, triggered: true, message: 'A new build has started. The static pages go live when it finishes, usually in a few minutes.' },
      };
    },
  },
};

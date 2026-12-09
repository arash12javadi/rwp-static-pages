-- rwp-static-pages: drop everything plugins/rwp-static-pages/schema.sql creates.
--
-- Run by POST /api/plugins/uninstall when the administrator chooses "wipe data".
-- Safe to re-run; runs inside one transaction.
--
-- The pages themselves are not touched: a snapshot is a copy. Static files a build already wrote stay
-- in that deployment until the next build, which writes none.

drop trigger if exists rwp_static_pages_touch on public.rwp_static_pages;

drop table if exists public.rwp_static_pages cascade;

drop function if exists public.rwp_static_pages_touch();

notify pgrst, 'reload schema';

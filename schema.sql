-- rwp-static-pages database schema.
-- Installed by the Plugins screen (POST /api/plugins/install-schema), never by
-- supabase/schema.sql. Safe to re-run.
--
-- One row per static page: the snapshot of a page as an anonymous visitor sees it, taken in the
-- administrator's browser (plugins/rwp-static-pages/lib/capture.ts). The build reads the enabled rows
-- with the publishable key and writes each one as a finished HTML file (server/staticPages.mjs).
--
-- Who may read it: everyone, but only the enabled rows. What a row holds is the public page itself, and
-- the build reads it before anyone signs in. Nothing in a row identifies who took it.
--
-- Who may write it: manage_options only. A row becomes HTML every visitor receives, so writing it is the
-- same power as the Theme Editor's head code, and it takes the same capability. The browser removes
-- scripts and event handlers when it takes the snapshot, and the build refuses a row that still has any.

create table if not exists public.rwp_static_pages (
  path text primary key,
  page_id bigint,
  enabled boolean not null default true,
  -- The owner's choices per block, { "<block key>": "live" | "static" }. A block that is not listed
  -- follows the plugin's suggestion; personal blocks (cart, account, sign-in) are always live.
  choices jsonb not null default '{}'::jsonb,
  html text not null default '',
  css text not null default '',
  -- Stylesheets the page loads from elsewhere (web fonts): https addresses, or paths on this site.
  head_links jsonb not null default '[]'::jsonb,
  lang text not null default '',
  dir text not null default '',
  title text not null default '',
  bytes integer not null default 0,
  -- The page's own updated_at when the snapshot was taken, so the admin screen can say it is out of date.
  page_updated_at timestamptz,
  captured_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'rwp_static_pages_page_id_fkey' and conrelid = 'public.rwp_static_pages'::regclass
  ) then
    alter table public.rwp_static_pages
      add constraint rwp_static_pages_page_id_fkey foreign key (page_id) references public.pages (id) on delete cascade;
  end if;
end $$;

-- Constraints are dropped first: a re-run must be able to replace a definition that changed.
-- The address rule is server/staticPages.mjs normalizeStaticPath: `/`, or segments of letters, digits and . _ ~ -.
alter table public.rwp_static_pages drop constraint if exists rwp_static_pages_path_check;
alter table public.rwp_static_pages add constraint rwp_static_pages_path_check
  check (char_length(path) between 1 and 200 and path ~ '^/([^/?#\s<>"''\\]+(/[^/?#\s<>"''\\]+)*)?$');

-- Every enabled row is written into a page every visitor downloads, so its size is bounded here.
alter table public.rwp_static_pages drop constraint if exists rwp_static_pages_size_check;
alter table public.rwp_static_pages add constraint rwp_static_pages_size_check
  check (char_length(html) <= 2000000 and char_length(css) <= 1000000 and char_length(title) <= 300
    and char_length(lang) <= 35 and dir in ('', 'ltr', 'rtl'));

alter table public.rwp_static_pages drop constraint if exists rwp_static_pages_json_check;
alter table public.rwp_static_pages add constraint rwp_static_pages_json_check
  check (jsonb_typeof(choices) = 'object' and pg_column_size(choices) <= 65536
    and jsonb_typeof(head_links) = 'array' and jsonb_array_length(head_links) <= 20);

create index if not exists rwp_static_pages_enabled_idx on public.rwp_static_pages (enabled);

-- The database sets the times: the admin screen compares them, and a browser clock can be wrong.
create or replace function public.rwp_static_pages_touch()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.captured_at := now();
  elsif new.html is distinct from old.html or new.css is distinct from old.css then
    new.captured_at := now();
  else
    new.captured_at := old.captured_at;
  end if;
  return new;
end;
$$;

-- Postgres has no "create trigger if not exists".
drop trigger if exists rwp_static_pages_touch on public.rwp_static_pages;
create trigger rwp_static_pages_touch
  before insert or update on public.rwp_static_pages
  for each row execute function public.rwp_static_pages_touch();

alter table public.rwp_static_pages enable row level security;

drop policy if exists "Anyone can read enabled static pages" on public.rwp_static_pages;
create policy "Anyone can read enabled static pages"
  on public.rwp_static_pages for select to anon
  using (enabled);

drop policy if exists "Signed-in users read enabled static pages, managers read all" on public.rwp_static_pages;
create policy "Signed-in users read enabled static pages, managers read all"
  on public.rwp_static_pages for select to authenticated
  using (enabled or public.user_has_cap('manage_options'));

drop policy if exists "Settings managers can add static pages" on public.rwp_static_pages;
create policy "Settings managers can add static pages"
  on public.rwp_static_pages for insert to authenticated
  with check (public.user_has_cap('manage_options'));

drop policy if exists "Settings managers can update static pages" on public.rwp_static_pages;
create policy "Settings managers can update static pages"
  on public.rwp_static_pages for update to authenticated
  using (public.user_has_cap('manage_options'))
  with check (public.user_has_cap('manage_options'));

drop policy if exists "Settings managers can delete static pages" on public.rwp_static_pages;
create policy "Settings managers can delete static pages"
  on public.rwp_static_pages for delete to authenticated
  using (public.user_has_cap('manage_options'));

-- RLS already refuses anon writes; this makes it explicit.
revoke insert, update, delete on table public.rwp_static_pages from anon;
grant select on table public.rwp_static_pages to anon, authenticated;
grant insert, update, delete on table public.rwp_static_pages to authenticated;

-- Without this PostgREST keeps serving the old column list and every new column reads as missing.
notify pgrst, 'reload schema';

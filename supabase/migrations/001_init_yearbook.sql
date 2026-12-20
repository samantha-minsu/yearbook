-- Run this migration in your Supabase Dashboard -> SQL Editor (or apply via Supabase MCP / CLI)
-- Project: yearbook (ellbbsgyatfwrmutkegg)

create table if not exists public.yearbook_archives (
  user_id uuid primary key references auth.users (id) on delete cascade,
  entries jsonb not null default '[]'::jsonb,
  refl jsonb not null default '{}'::jsonb,
  boards jsonb not null default '[]'::jsonb,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.yearbook_archives enable row level security;

revoke all on table public.yearbook_archives from anon, public;
grant select, insert, update, delete on table public.yearbook_archives to authenticated;

create policy "Users can view own yearbook archive"
  on public.yearbook_archives
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can insert own yearbook archive"
  on public.yearbook_archives
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update own yearbook archive"
  on public.yearbook_archives
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own yearbook archive"
  on public.yearbook_archives
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.touch_yearbook_archives_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_touch_yearbook_archives_updated_at on public.yearbook_archives;
create trigger trg_touch_yearbook_archives_updated_at
  before update on public.yearbook_archives
  for each row
  execute function public.touch_yearbook_archives_updated_at();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'media',
  'media',
  false,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/heic',
    'image/heif',
    'video/mp4',
    'video/quicktime',
    'video/webm'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Users can read own media"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Users can upload own media"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Users can update own media"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Users can delete own media"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Remember Me — picture attachments migration (strictly additive)
-- Run this once in the Supabase SQL Editor. Safe to run more than once.
--
-- Adds only:
--   1. public.journal_entries.attachments  (jsonb array, default '[]')
--   2. a private Storage bucket named "journal-media" (JPEG only, 10 MB limit)
--   3. owner-only Storage policies: a signed-in user may read, add, and delete
--      objects only inside their own  <user-id>/...  folder.
--
-- Nothing is deleted or overwritten: every statement only creates something
-- that is missing, and existing rows, entries, files and policies are left
-- untouched. The whole script runs in one transaction, so any failure rolls
-- everything back.
--
-- Photos are stored privately; there are no public URLs. Existing entries keep
-- working while this has not been run (the website syncs text without photos).

begin;

-- 1. Attachment metadata rides on the journal row (same sync/LWW as the entry).
--    Postgres fills existing rows with the default '[]' automatically.
alter table public.journal_entries
  add column if not exists attachments jsonb not null default '[]'::jsonb;

-- Enforce the array shape, but never rewrite rows: if an existing value were
-- not an array, adding the constraint fails and the whole transaction rolls
-- back without changing anything.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'journal_entries_attachments_is_array'
      and conrelid = 'public.journal_entries'::regclass
  ) then
    alter table public.journal_entries
      add constraint journal_entries_attachments_is_array
      check (jsonb_typeof(attachments) = 'array');
  end if;
end $$;

-- 2. Private bucket for compressed photos + thumbnails. If a bucket with this
--    id already existed, it is left completely untouched (do nothing).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('journal-media', 'journal-media', false, 10485760, array['image/jpeg'])
on conflict (id) do nothing;

-- 3. Owner-only Storage access. Object paths look like:
--      <auth-user-id>/<entry-id>/<attachment-id>.jpg
--      <auth-user-id>/<entry-id>/<attachment-id>.thumb.jpg
-- Select also covers listing a folder and creating signed viewing URLs.
-- Each policy is created only if a policy with that exact name does not exist.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'journal_media_select_own'
  ) then
    execute $p$create policy "journal_media_select_own"
      on storage.objects for select
      to authenticated
      using (
        bucket_id = 'journal-media'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      )$p$;
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'journal_media_insert_own'
  ) then
    execute $p$create policy "journal_media_insert_own"
      on storage.objects for insert
      to authenticated
      with check (
        bucket_id = 'journal-media'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      )$p$;
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'journal_media_delete_own'
  ) then
    execute $p$create policy "journal_media_delete_own"
      on storage.objects for delete
      to authenticated
      using (
        bucket_id = 'journal-media'
        and (storage.foldername(name))[1] = (select auth.uid())::text
      )$p$;
  end if;
end $$;

commit;

-- Optional verification (run separately after the migration):
--   select column_name, data_type, column_default, is_nullable
--     from information_schema.columns
--    where table_schema = 'public' and table_name = 'journal_entries'
--      and column_name = 'attachments';
--   select id, public, file_size_limit, allowed_mime_types
--     from storage.buckets where id = 'journal-media';
--   select policyname, cmd
--     from pg_policies
--    where schemaname = 'storage' and tablename = 'objects'
--      and policyname like 'journal_media_%';

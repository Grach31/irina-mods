-- Private Time Machine history.
--
-- Additive policies only. The existing private bucket `myspace-moda-drafts`
-- stays private; Moda keeps its `drafts/` prefix and its own policies. Time
-- Machine cards live under `history/<story>/` and are readable by the owner
-- and by the existing technical Publisher account. There is no UPDATE/DELETE
-- policy, no public bucket and no public catalog write.
--
-- Apply this file on the isolated stand only after approval. It is not
-- executed by GCC and is not applied by this branch.

-- The file is rerunnable: it replaces only its own three policies.
drop policy if exists "myspace_private_history_owner_read" on storage.objects;
drop policy if exists "myspace_private_history_publisher_read" on storage.objects;
drop policy if exists "myspace_private_history_publisher_insert" on storage.objects;

-- Owner: the same Supabase Auth user that already reads private Moda drafts.
create policy "myspace_private_history_owner_read"
on storage.objects for select to authenticated
using (
  bucket_id = 'myspace-moda-drafts'
  and (storage.foldername(name))[1] = 'history'
  and auth.uid() = '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
);

-- Existing Publisher account: read back every uploaded object.
create policy "myspace_private_history_publisher_read"
on storage.objects for select to grach_moda_publisher
using (
  bucket_id = 'myspace-moda-drafts'
  and (storage.foldername(name))[1] = 'history'
);

-- Existing Publisher account: create images and the manifest. No overwrite:
-- the Publisher client always sends `x-upsert: false` and compares bytes.
create policy "myspace_private_history_publisher_insert"
on storage.objects for insert to grach_moda_publisher
with check (
  bucket_id = 'myspace-moda-drafts'
  and (storage.foldername(name))[1] = 'history'
  and (
    name ~ '^history/[a-z0-9][a-z0-9-]{2,95}/manifest\.json$'
    or name ~ '^history/[a-z0-9][a-z0-9-]{2,95}/[a-f0-9]{64}\.jpg$'
  )
);

-- Read-only verification: owner and Publisher must see exactly the history
-- prefix; an anonymous request must see no rows.
-- select bucket_id, name from storage.objects
--  where bucket_id = 'myspace-moda-drafts' and name like 'history/%';

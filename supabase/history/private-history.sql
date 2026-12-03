-- Time Machine history in the existing private bucket.
-- Additive: Moda keeps its drafts/ policies. The Publisher role keeps only
-- SELECT/INSERT and is bound to the exact technical Auth subject. No
-- UPDATE/DELETE policy is created and no public/anon role is granted access.
--
-- This is the same policy set as GCC
-- supabase/migrations/20261204120000_scope_time_machine_publisher_to_history.sql.
-- Apply it once on an isolated Supabase stand; do not apply it to production
-- from this branch.

DROP POLICY IF EXISTS myspace_private_history_owner_read ON storage.objects;
DROP POLICY IF EXISTS myspace_private_history_publisher_read ON storage.objects;
DROP POLICY IF EXISTS myspace_private_history_publisher_insert ON storage.objects;
DROP POLICY IF EXISTS time_machine_publisher_read ON storage.objects;
DROP POLICY IF EXISTS time_machine_publisher_insert ON storage.objects;
DROP POLICY IF EXISTS time_machine_owner_read ON storage.objects;

CREATE POLICY time_machine_publisher_read ON storage.objects
FOR SELECT TO grach_moda_publisher
USING (
    bucket_id = 'myspace-moda-drafts'
    AND (SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'sub') = '3f304e3a-fd13-4de8-aefa-5993ee654f18'
    AND name ~ '^history/[a-z0-9][a-z0-9-]{2,95}/([a-f0-9]{64}[.]jpg|manifest[.]json)$'
    -- A plain upload may need SELECT when it returns the inserted row.
    AND storage.allow_any_operation(ARRAY['object.list','object.get_authenticated',
        'object.get_authenticated_info','object.upload'])
);

CREATE POLICY time_machine_publisher_insert ON storage.objects
FOR INSERT TO grach_moda_publisher
WITH CHECK (
    bucket_id = 'myspace-moda-drafts'
    AND (SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'sub') = '3f304e3a-fd13-4de8-aefa-5993ee654f18'
    AND name ~ '^history/[a-z0-9][a-z0-9-]{2,95}/([a-f0-9]{64}[.]jpg|manifest[.]json)$'
    AND storage.allow_only_operation('object.upload')
);

-- The owner keeps the existing Moda read policy. This separate policy makes
-- the history prefix readable in the owner's normal Supabase Auth session.
CREATE POLICY time_machine_owner_read ON storage.objects
FOR SELECT TO authenticated
USING (
    bucket_id = 'myspace-moda-drafts'
    AND (SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'sub') = '9983fe8e-9a69-4ed5-b8ec-f8e056c2f280'
    AND name ~ '^history/[a-z0-9][a-z0-9-]{2,95}/([a-f0-9]{64}[.]jpg|manifest[.]json)$'
    AND storage.allow_any_operation(ARRAY['object.list','object.get_authenticated',
        'object.get_authenticated_info'])
);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                   WHERE schemaname = 'storage' AND tablename = 'objects'
                     AND policyname = 'time_machine_publisher_read'
                     AND cmd = 'SELECT' AND 'grach_moda_publisher' = ANY(roles)
                     AND qual LIKE '%history/%')
       OR NOT EXISTS (SELECT 1 FROM pg_policies
                      WHERE schemaname = 'storage' AND tablename = 'objects'
                        AND policyname = 'time_machine_publisher_insert'
                        AND cmd = 'INSERT' AND 'grach_moda_publisher' = ANY(roles)
                        AND with_check LIKE '%history/%')
       OR NOT EXISTS (SELECT 1 FROM pg_policies
                      WHERE schemaname = 'storage' AND tablename = 'objects'
                        AND policyname = 'time_machine_owner_read'
                        AND cmd = 'SELECT' AND 'authenticated' = ANY(roles)
                        AND qual LIKE '%history/%')
    THEN
        RAISE EXCEPTION 'Missing Time Machine history policies';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies
               WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname LIKE 'time_machine_%'
                 AND (roles && ARRAY['public', 'anon']::name[]))
    THEN
        RAISE EXCEPTION 'Time Machine history policy is visible to anonymous roles';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies
               WHERE schemaname = 'storage' AND tablename = 'objects'
                 AND policyname LIKE 'time_machine_%'
                 AND cmd IN ('UPDATE', 'DELETE', 'ALL'))
    THEN
        RAISE EXCEPTION 'Time Machine history must not allow update or delete';
    END IF;
    IF has_table_privilege('grach_moda_publisher', 'storage.objects', 'UPDATE')
       OR has_table_privilege('grach_moda_publisher', 'storage.objects', 'DELETE')
       OR NOT has_table_privilege('grach_moda_publisher', 'storage.objects', 'SELECT')
       OR NOT has_table_privilege('grach_moda_publisher', 'storage.objects', 'INSERT')
    THEN
        RAISE EXCEPTION 'Unexpected Time Machine Publisher privileges';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.buckets
                   WHERE id = 'myspace-moda-drafts' AND NOT public)
    THEN
        RAISE EXCEPTION 'The private history bucket must stay private';
    END IF;
END
$$;

-- Read-only verification for an isolated stand. Expect exactly the three
-- time_machine_* policies above, no public/anon roles, and no UPDATE/DELETE.
-- select policyname, cmd, roles, qual, with_check from pg_policies
--  where schemaname='storage' and tablename='objects' and policyname like 'time_machine_%';

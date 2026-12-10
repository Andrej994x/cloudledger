-- pgTAP: R4 (A04-001, A04-002, OD-10). Users cannot write pictures (so they cannot mint signed
-- upload URLs); orphaned pictures are found for the worker's sweep.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);

select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
            and policyname like 'avatars_%' and cmd = 'INSERT'), 0,
  'there is no insert policy for pictures: only the server stores them');
select is((select array_agg(cmd::text order by cmd::text) from pg_policies
            where schemaname = 'storage' and tablename = 'objects' and policyname like 'avatars_%'),
  array['DELETE', 'SELECT'], 'users can still read and delete their own pictures');

select ok(not has_function_privilege('authenticated', 'public.avatar_orphans(integer, integer)', 'execute')
      and not has_function_privilege('anon', 'public.avatar_orphans(integer, integer)', 'execute'),
  'users cannot list orphaned pictures');
select ok(has_function_privilege('service_role', 'public.avatar_orphans(integer, integer)', 'execute'),
  'the worker can');

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-8000-0000000029a1', 'r4-a@example.test', 'authenticated', 'authenticated');
insert into storage.objects (bucket_id, name, created_at) values
  ('avatars', '00000000-0000-4000-8000-0000000029a1/avatar-current0001.webp', now() - interval '1 hour'),
  ('avatars', '00000000-0000-4000-8000-0000000029a1/avatar-replaced001.webp', now() - interval '1 hour'),
  ('avatars', '00000000-0000-4000-8000-0000000029a1/avatar-inflight001.webp', now()),
  ('avatars', '00000000-0000-4000-8000-0000000029a9/avatar-deleted0001.webp', now() - interval '1 hour');
update public.profiles set avatar_path = '00000000-0000-4000-8000-0000000029a1/avatar-current0001.webp'
 where id = '00000000-0000-4000-8000-0000000029a1';

create temp table orphans as select name from public.avatar_orphans(900);
select ok(exists (select 1 from orphans where name like '%avatar-replaced001.webp'),
  'a replaced picture is an orphan');
select ok(exists (select 1 from orphans where name like '%avatar-deleted0001.webp'),
  'a picture of a deleted account is an orphan');
select ok(not exists (select 1 from orphans where name like '%avatar-current0001.webp'),
  'the current picture is not an orphan');
select ok(not exists (select 1 from orphans where name like '%avatar-inflight001.webp'),
  'an upload within the grace period is not an orphan yet');

select * from finish();
rollback;

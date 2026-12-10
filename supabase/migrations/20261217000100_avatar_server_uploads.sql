-- R4 (A04-001, A04-002, A04-005; owner decisions OD-10 and OD-11): profile pictures are
-- stored only by the server.
--
-- Signed users could previously insert into their own avatar folder. That permission also let
-- them mint signed upload URLs (`createSignedUploadUrl`), which stay valid for about two hours
-- and are honoured without RLS or the session check, so an object could be recreated after the
-- account was deleted (A04-001). Users now have no insert permission at all: the server
-- validates and re-encodes each picture (OD-11), then stores it after confirming the live
-- session (`src/server/avatar-actions.ts`). Reading and deleting one's own folder are unchanged.
--
-- Cleanup is retryable (OD-10): any picture object that no profile points at, and that is older
-- than a grace period covering an upload still in flight, is an orphan. The worker removes
-- orphans through the Storage API (`sweepOrphanAvatars`), so leftovers from a failed removal,
-- an interrupted replacement or a deleted account disappear on the next maintenance run.

drop policy avatars_insert_own on storage.objects;

-- Orphaned picture objects, oldest first. Service role only (the worker).
create function public.avatar_orphans(p_grace_seconds integer, p_limit integer default 1000)
returns table (name text)
language sql
stable
security definer
set search_path = ''
as $$
  select o.name
    from storage.objects o
   where o.bucket_id = 'avatars'
     and o.created_at < now() - make_interval(secs => greatest(p_grace_seconds, 0))
     and not exists (select 1 from public.profiles p where p.avatar_path = o.name)
   order by o.created_at, o.name
   limit least(greatest(coalesce(p_limit, 1000), 1), 1000);
$$;

revoke all on function public.avatar_orphans(integer, integer) from public, anon, authenticated;
grant execute on function public.avatar_orphans(integer, integer) to service_role;

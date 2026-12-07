-- F-17: saved views can be renamed and updated in place (the table allowed only select, insert
-- and delete). Only the owner of a view, while still a member of its organization, may change
-- its name or state; the user, organization and page of a view never change.

grant update (name, state) on public.saved_views to authenticated;

create policy saved_views_update on public.saved_views for update to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('org.view')))
  with check (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('org.view')));

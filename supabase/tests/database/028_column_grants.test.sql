-- pgTAP: R3b (A08-NV-2). Inventory of the columns signed-in users may write. Any grant change
-- fails this test until the inventory is updated, so every new writable column is reviewed.
-- RLS still decides which rows; this pins which columns.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(3);

select results_eq(
  $$ select line collate "default" from (
       select table_name::text || ' ' || privilege_type::text || ' '
                || string_agg(column_name::text, ',' order by column_name::text collate "C") as line
         from information_schema.column_privileges
        where table_schema = 'public' and grantee = 'authenticated'
          and privilege_type in ('INSERT', 'UPDATE')
        group by table_name, privilege_type) x
     order by line collate "C" $$,
  $$ values
    ('budgets INSERT active,amount,client_id,created_at,created_by,currency,environment_id,id,name,organization_id,period,project_id,scope_type,subscription_id,thresholds,updated_at'),
    ('budgets UPDATE active,amount,currency,name,period,thresholds'),
    ('classification_rules INSERT client_id,created_at,enabled,environment_id,id,match_key,match_type,match_value,name,organization_id,priority,project_id'),
    ('classification_rules UPDATE enabled,environment_id,match_key,match_type,match_value,name,priority,project_id'),
    ('client_members INSERT client_id,created_at,organization_id,user_id'),
    ('clients INSERT archived_at,color,contact_email,contact_name,contact_phone,created_at,created_by,description,id,industry,name,notes,organization_id,tags,updated_at,website'),
    ('clients UPDATE archived_at,color,contact_email,contact_name,contact_phone,description,industry,name,notes,tags,website'),
    ('cloud_connections UPDATE display_name'),
    ('cloud_subscriptions UPDATE is_selected'),
    ('environments INSERT color,created_at,id,kind,name,organization_id,sort_order'),
    ('environments UPDATE color,kind,name,sort_order'),
    ('governance_policies INSERT client_id,created_at,enabled,id,organization_id,require_budget,require_environment,require_project,required_tags,updated_at,updated_by'),
    ('governance_policies UPDATE enabled,require_budget,require_environment,require_project,required_tags,updated_by'),
    ('monitor_alert_history INSERT actor_id,alert_id,client_id,created_at,event_type,from_status,id,note,organization_id,to_status'),
    ('monitor_alerts UPDATE assigned_to,status'),
    ('notification_preferences INSERT category,email,in_app,organization_id,updated_at,user_id'),
    ('notification_preferences UPDATE category,email,in_app,organization_id,updated_at,user_id'),
    ('notifications UPDATE read_at'),
    ('organization_invitations INSERT client_access,client_ids,email,expires_at,id,invited_by,organization_id,role,token_hash'),
    ('organization_invitations UPDATE revoked_at'),
    ('organization_members UPDATE client_access,role'),
    ('organizations UPDATE default_currency,name,settings,timezone,type'),
    ('profiles UPDATE avatar_path,currency,default_organization_id,full_name,onboarding_completed_at,theme,timezone'),
    ('projects INSERT archived_at,client_id,color,created_at,description,id,name,organization_id,owner_name,updated_at'),
    ('projects UPDATE archived_at,color,description,name,owner_name'),
    ('recommendation_history INSERT actor_id,client_id,created_at,event_type,from_status,id,note,organization_id,recommendation_id,to_status'),
    ('recommendations UPDATE assigned_to,status'),
    ('reports INSERT client_id,date_from,date_to,format,generated_at,generated_by,id,organization_id,report_type,scope'),
    ('resource_relationships INSERT client_id,created_at,created_by,evidence,id,organization_id,origin,relation_type,source_resource_id,target_resource_id'),
    ('resources UPDATE environment_id,environment_source,project_id,project_source'),
    ('saved_views INSERT created_at,id,name,organization_id,page,state,user_id'),
    ('saved_views UPDATE name,state'),
    ('security_finding_history INSERT actor_id,client_id,created_at,event_type,finding_id,from_status,id,note,organization_id,to_status'),
    ('security_findings UPDATE assigned_to,status')
  $$,
  'the columns signed-in users may insert or update are exactly the reviewed set');

-- Tenant, owner and key columns are never updatable, except on the caller's own notification
-- preferences, where the update policy's WITH CHECK pins both to the caller (upsert).
select results_eq(
  $$ select line collate "default" from (
       select table_name::text || '.' || column_name::text as line
         from information_schema.column_privileges
        where table_schema = 'public' and grantee = 'authenticated' and privilege_type = 'UPDATE'
          and column_name::text in ('organization_id', 'client_id', 'user_id', 'created_by', 'id')) x
     order by line collate "C" $$,
  $$ values ('notification_preferences.organization_id'), ('notification_preferences.user_id') $$,
  'no tenant, owner or key column is updatable by users (one reviewed exception)');

select is(
  (select count(*)::int from information_schema.table_privileges
    where table_schema = 'public' and grantee = 'anon'
      and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
  0, 'anonymous callers cannot write any public table');

select * from finish();
rollback;

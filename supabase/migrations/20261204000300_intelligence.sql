-- =============================================================================
-- CloudLedger — Migration 0300: cost, budgets, security posture, recommendations,
-- monitoring and governance.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Costs (kept separate from inventory). One row per subscription/day/resource/meter.
-- Amounts are stored in the billing currency and never summed across currencies.
-- -----------------------------------------------------------------------------
create table public.cost_records (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  resource_id uuid,
  resource_external_id text,
  usage_date date not null,
  service_name text not null check (char_length(service_name) <= 200),
  meter_category text,
  resource_group text,
  region text,
  charge_type text not null default 'usage' check (charge_type in ('usage', 'purchase', 'refund', 'credit', 'tax', 'other')),
  cost numeric(18, 6) not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  -- Deterministic idempotency key produced by the ingesting code.
  dedupe_key text not null check (char_length(dedupe_key) <= 128),
  source text not null default 'provider' check (source in ('provider', 'synthetic')),
  ingested_at timestamptz not null default now(),
  unique (subscription_id, usage_date, dedupe_key),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete set null (resource_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index cost_records_org_date_idx on public.cost_records (organization_id, usage_date);
create index cost_records_client_date_idx on public.cost_records (client_id, usage_date);
create index cost_records_resource_idx on public.cost_records (resource_id, usage_date) where resource_id is not null;

-- Internal CloudLedger budgets (never synchronized to provider budgets).
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  client_id uuid,
  scope_type text not null check (scope_type in ('organization', 'client', 'subscription', 'project', 'environment')),
  subscription_id uuid,
  project_id uuid,
  environment_id uuid,
  name text not null check (char_length(name) between 2 and 100),
  amount numeric(14, 2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  period text not null default 'monthly' check (period in ('monthly', 'quarterly', 'annual')),
  thresholds smallint[] not null default '{50,80,90,100}'
    check (cardinality(thresholds) between 1 and 8 and 0 < all (thresholds) and 200 >= all (thresholds)),
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, project_id) references public.projects (client_id, id) on delete cascade,
  foreign key (organization_id, environment_id) references public.environments (organization_id, id) on delete cascade,
  check (
    (scope_type = 'organization' and client_id is null and subscription_id is null and project_id is null and environment_id is null)
    or (scope_type = 'client' and client_id is not null and subscription_id is null and project_id is null and environment_id is null)
    or (scope_type = 'subscription' and client_id is not null and subscription_id is not null)
    or (scope_type = 'project' and client_id is not null and project_id is not null)
    or (scope_type = 'environment' and environment_id is not null)
  )
);
create index budgets_org_idx on public.budgets (organization_id);
create trigger budgets_updated_at before update on public.budgets
  for each row execute function private.set_updated_at();
create trigger budgets_immutable before update on public.budgets
  for each row execute function private.forbid_tenant_change();

create table public.budget_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  budget_id uuid not null references public.budgets (id) on delete cascade,
  period_start date not null,
  threshold smallint not null,
  actual_amount numeric(14, 2) not null,
  forecast_amount numeric(14, 2),
  currency text not null,
  triggered_at timestamptz not null default now(),
  unique (budget_id, period_start, threshold)
);
create index budget_alerts_org_idx on public.budget_alerts (organization_id, triggered_at desc);

-- -----------------------------------------------------------------------------
-- Security posture
-- -----------------------------------------------------------------------------
create table public.security_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid,
  resource_id uuid,
  rule_id text not null check (char_length(rule_id) <= 120),
  source text not null check (source in ('cloudledger', 'defender', 'advisor')),
  external_id text,
  dedupe_key text not null check (char_length(dedupe_key) <= 300),
  title text not null check (char_length(title) <= 300),
  severity text not null check (severity in ('critical', 'high', 'medium', 'low', 'informational')),
  description text not null check (char_length(description) <= 4000),
  evidence jsonb not null default '{}'::jsonb,
  risk text check (char_length(risk) <= 4000),
  remediation text check (char_length(remediation) <= 4000),
  portal_url text check (portal_url is null or portal_url ~ '^https://portal\.azure\.com/'),
  status text not null default 'open' check (status in ('open', 'acknowledged', 'in_progress', 'resolved', 'accepted_risk', 'false_positive')),
  assigned_to uuid references auth.users (id) on delete set null,
  first_detected_at timestamptz not null default now(),
  last_observed_at timestamptz not null default now(),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, dedupe_key),
  unique (client_id, id),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index security_findings_client_status_idx on public.security_findings (client_id, status, severity);
create index security_findings_resource_idx on public.security_findings (resource_id);
create trigger security_findings_updated_at before update on public.security_findings
  for each row execute function private.set_updated_at();
create trigger security_findings_immutable before update on public.security_findings
  for each row execute function private.forbid_tenant_change();

create table public.security_finding_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  finding_id uuid not null,
  event_type text not null check (event_type in ('detected', 'status_changed', 'note', 'reopened', 'auto_resolved', 'assigned')),
  from_status text,
  to_status text,
  note text check (char_length(note) <= 2000),
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (client_id, finding_id) references public.security_findings (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index security_finding_history_finding_idx on public.security_finding_history (finding_id, created_at);

-- -----------------------------------------------------------------------------
-- Recommendations
-- -----------------------------------------------------------------------------
create table public.recommendations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid,
  resource_id uuid,
  rule_id text not null check (char_length(rule_id) <= 120),
  category text not null check (category in ('cost', 'security', 'reliability', 'performance', 'operational', 'governance')),
  priority text not null check (priority in ('critical', 'high', 'medium', 'low')),
  title text not null check (char_length(title) <= 300),
  explanation text not null check (char_length(explanation) <= 4000),
  evidence jsonb not null default '{}'::jsonb,
  recommended_action text not null check (char_length(recommended_action) <= 4000),
  estimated_monthly_savings numeric(14, 2) check (estimated_monthly_savings is null or estimated_monthly_savings >= 0),
  savings_currency text check (savings_currency is null or savings_currency ~ '^[A-Z]{3}$'),
  confidence text not null default 'medium' check (confidence in ('high', 'medium', 'low')),
  limitations text check (char_length(limitations) <= 2000),
  sources text[] not null default '{cloudledger}',
  external_id text,
  dedupe_key text not null check (char_length(dedupe_key) <= 300),
  status text not null default 'open' check (status in ('open', 'acknowledged', 'in_progress', 'dismissed', 'accepted_risk', 'completed')),
  assigned_to uuid references auth.users (id) on delete set null,
  first_detected_at timestamptz not null default now(),
  last_evaluated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, dedupe_key),
  unique (client_id, id),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  check ((estimated_monthly_savings is null) = (savings_currency is null))
);
create index recommendations_client_status_idx on public.recommendations (client_id, status, priority);
create index recommendations_resource_idx on public.recommendations (resource_id);
create trigger recommendations_updated_at before update on public.recommendations
  for each row execute function private.set_updated_at();
create trigger recommendations_immutable before update on public.recommendations
  for each row execute function private.forbid_tenant_change();

create table public.recommendation_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  recommendation_id uuid not null,
  event_type text not null check (event_type in ('detected', 'status_changed', 'note', 'reopened', 'auto_resolved', 'assigned')),
  from_status text,
  to_status text,
  note text check (char_length(note) <= 2000),
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (client_id, recommendation_id) references public.recommendations (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index recommendation_history_rec_idx on public.recommendation_history (recommendation_id, created_at);

-- -----------------------------------------------------------------------------
-- Monitoring (normalized, downsampled summaries — never raw logs)
-- -----------------------------------------------------------------------------
create table public.metric_records (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  client_id uuid not null,
  resource_id uuid not null,
  metric text not null check (metric in ('cpu_percent', 'memory_percent', 'requests', 'http_5xx', 'response_time_ms', 'dtu_percent', 'storage_percent', 'availability_percent', 'network_in_bytes', 'network_out_bytes', 'disk_iops')),
  aggregation text not null check (aggregation in ('average', 'maximum', 'total')),
  granularity text not null check (granularity in ('PT1H', 'P1D')),
  bucket_start timestamptz not null,
  value double precision not null,
  unique (resource_id, metric, granularity, bucket_start),
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index metric_records_resource_time_idx on public.metric_records (resource_id, metric, bucket_start desc);
create index metric_records_org_time_idx on public.metric_records (organization_id, bucket_start);

create table public.health_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid,
  resource_id uuid,
  source text not null check (source in ('resource_health', 'service_health', 'cloudledger')),
  external_id text not null check (char_length(external_id) <= 300),
  health_state text not null check (health_state in ('available', 'degraded', 'unavailable', 'unknown')),
  title text not null check (char_length(title) <= 300),
  summary text check (char_length(summary) <= 4000),
  impacted_service text,
  impacted_region text,
  started_at timestamptz not null,
  resolved_at timestamptz,
  last_observed_at timestamptz not null default now(),
  unique (organization_id, source, external_id),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index health_events_client_time_idx on public.health_events (client_id, started_at desc);

-- -----------------------------------------------------------------------------
-- Governance (CloudLedger assessment policies — not Azure Policy)
-- -----------------------------------------------------------------------------
create table public.governance_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  -- null = organization default; a client policy overrides the organization default.
  client_id uuid,
  required_tags text[] not null default '{Owner,Environment,CostCenter}' check (cardinality(required_tags) <= 20),
  require_environment boolean not null default true,
  require_project boolean not null default false,
  require_budget boolean not null default true,
  enabled boolean not null default true,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create unique index governance_policies_scope_uidx on public.governance_policies (organization_id, client_id) nulls not distinct;
create trigger governance_policies_updated_at before update on public.governance_policies
  for each row execute function private.set_updated_at();
create trigger governance_policies_immutable before update on public.governance_policies
  for each row execute function private.forbid_tenant_change();

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------
alter table public.cost_records enable row level security;
alter table public.budgets enable row level security;
alter table public.budget_alerts enable row level security;
alter table public.security_findings enable row level security;
alter table public.security_finding_history enable row level security;
alter table public.recommendations enable row level security;
alter table public.recommendation_history enable row level security;
alter table public.metric_records enable row level security;
alter table public.health_events enable row level security;
alter table public.governance_policies enable row level security;

grant select on public.cost_records to authenticated;
create policy cost_records_select on public.cost_records for select to authenticated
  using (client_id in (select private.accessible_client_ids('costs.view')));

-- Budgets: organization-wide and environment budgets aggregate across clients, so they are
-- visible only to members who can see every client.
grant select, insert, delete on public.budgets to authenticated;
grant update (name, amount, currency, period, thresholds, active) on public.budgets to authenticated;
create policy budgets_select on public.budgets for select to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('costs.view')))
    or client_id in (select private.accessible_client_ids('costs.view'))
  );
create policy budgets_insert on public.budgets for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and (
      (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('budgets.manage')))
      or client_id in (select private.accessible_client_ids('budgets.manage'))
    )
  );
create policy budgets_update on public.budgets for update to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('budgets.manage')))
    or client_id in (select private.accessible_client_ids('budgets.manage'))
  )
  with check (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('budgets.manage')))
    or client_id in (select private.accessible_client_ids('budgets.manage'))
  );
create policy budgets_delete on public.budgets for delete to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('budgets.manage')))
    or client_id in (select private.accessible_client_ids('budgets.manage'))
  );

grant select on public.budget_alerts to authenticated;
create policy budget_alerts_select on public.budget_alerts for select to authenticated
  using (exists (select 1 from public.budgets b where b.id = budget_id));

grant select on public.security_findings to authenticated;
grant update (status, assigned_to) on public.security_findings to authenticated;
create policy findings_select on public.security_findings for select to authenticated
  using (client_id in (select private.accessible_client_ids('security.view')));
create policy findings_update on public.security_findings for update to authenticated
  using (client_id in (select private.accessible_client_ids('security.manage')))
  with check (client_id in (select private.accessible_client_ids('security.manage')));

grant select, insert on public.security_finding_history to authenticated;
create policy finding_history_select on public.security_finding_history for select to authenticated
  using (client_id in (select private.accessible_client_ids('security.view')));
create policy finding_history_insert on public.security_finding_history for insert to authenticated
  with check (
    client_id in (select private.accessible_client_ids('security.manage'))
    and event_type = 'note'
    and actor_id = (select auth.uid())
    and from_status is null and to_status is null
  );

grant select on public.recommendations to authenticated;
grant update (status, assigned_to) on public.recommendations to authenticated;
create policy recommendations_select on public.recommendations for select to authenticated
  using (client_id in (select private.accessible_client_ids('recommendations.view')));
create policy recommendations_update on public.recommendations for update to authenticated
  using (client_id in (select private.accessible_client_ids('recommendations.manage')))
  with check (client_id in (select private.accessible_client_ids('recommendations.manage')));

grant select, insert on public.recommendation_history to authenticated;
create policy recommendation_history_select on public.recommendation_history for select to authenticated
  using (client_id in (select private.accessible_client_ids('recommendations.view')));
create policy recommendation_history_insert on public.recommendation_history for insert to authenticated
  with check (
    client_id in (select private.accessible_client_ids('recommendations.manage'))
    and event_type = 'note'
    and actor_id = (select auth.uid())
    and from_status is null and to_status is null
  );

grant select on public.metric_records, public.health_events to authenticated;
create policy metric_records_select on public.metric_records for select to authenticated
  using (client_id in (select private.accessible_client_ids('monitoring.view')));
create policy health_events_select on public.health_events for select to authenticated
  using (client_id in (select private.accessible_client_ids('monitoring.view')));

grant select, insert on public.governance_policies to authenticated;
grant update (required_tags, require_environment, require_project, require_budget, enabled, updated_by)
  on public.governance_policies to authenticated;
create policy governance_select on public.governance_policies for select to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission('governance.view')))
    or client_id in (select private.accessible_client_ids('governance.view'))
  );
create policy governance_insert on public.governance_policies for insert to authenticated
  with check (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('governance.manage')))
    or client_id in (select private.accessible_client_ids('governance.manage'))
  );
create policy governance_update on public.governance_policies for update to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('governance.manage')))
    or client_id in (select private.accessible_client_ids('governance.manage'))
  )
  with check (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('governance.manage')))
    or client_id in (select private.accessible_client_ids('governance.manage'))
  );

grant all on public.cost_records, public.budgets, public.budget_alerts, public.security_findings,
  public.security_finding_history, public.recommendations, public.recommendation_history,
  public.metric_records, public.health_events, public.governance_policies to service_role;

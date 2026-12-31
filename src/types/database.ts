
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "audit_logs": {
                  Row: {
                    "action": string,"actor_id": string | null,"actor_label": string,"client_id": string | null,"created_at": string,"id": number,"metadata": NonNullable<Json>,"organization_id": string,"target_id": string | null,"target_type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"actor_label": string,"client_id"?: string | null,"created_at"?: string,"id"?: never,"metadata"?: NonNullable<Json>,"organization_id": string,"target_id"?: string | null,"target_type": string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"actor_label"?: string,"client_id"?: string | null,"created_at"?: string,"id"?: never,"metadata"?: NonNullable<Json>,"organization_id"?: string,"target_id"?: string | null,"target_type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_logs_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"budget_alerts": {
                  Row: {
                    "actual_amount": number,"budget_id": string,"currency": string,"forecast_amount": number | null,"id": string,"organization_id": string,"period_start": string,"threshold": number,"triggered_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actual_amount": number,"budget_id": string,"currency": string,"forecast_amount"?: number | null,"id"?: string,"organization_id": string,"period_start": string,"threshold": number,"triggered_at"?: string
                  }
                  Update: {
                    "actual_amount"?: number,"budget_id"?: string,"currency"?: string,"forecast_amount"?: number | null,"id"?: string,"organization_id"?: string,"period_start"?: string,"threshold"?: number,"triggered_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budget_alerts_budget_fkey"
      columns: ["organization_id","budget_id"]
isOneToOne: false
      referencedRelation: "budgets"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "budget_alerts_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"budgets": {
                  Row: {
                    "active": boolean,"amount": number,"client_id": string | null,"created_at": string,"created_by": string | null,"currency": string,"environment_id": string | null,"id": string,"name": string,"organization_id": string,"period": string,"project_id": string | null,"scope_type": string,"subscription_id": string | null,"thresholds": (number)[],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "active"?: boolean,"amount": number,"client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency": string,"environment_id"?: string | null,"id"?: string,"name": string,"organization_id": string,"period"?: string,"project_id"?: string | null,"scope_type": string,"subscription_id"?: string | null,"thresholds"?: (number)[],"updated_at"?: string
                  }
                  Update: {
                    "active"?: boolean,"amount"?: number,"client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"environment_id"?: string | null,"id"?: string,"name"?: string,"organization_id"?: string,"period"?: string,"project_id"?: string | null,"scope_type"?: string,"subscription_id"?: string | null,"thresholds"?: (number)[],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "budgets_client_id_project_id_fkey"
      columns: ["client_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "budgets_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "budgets_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "budgets_organization_id_environment_id_fkey"
      columns: ["organization_id","environment_id"]
isOneToOne: false
      referencedRelation: "environments"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "budgets_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"classification_rules": {
                  Row: {
                    "client_id": string | null,"created_at": string,"enabled": boolean,"environment_id": string | null,"id": string,"match_key": string | null,"match_type": string,"match_value": string,"name": string,"organization_id": string,"priority": number,"project_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id"?: string | null,"created_at"?: string,"enabled"?: boolean,"environment_id"?: string | null,"id"?: string,"match_key"?: string | null,"match_type": string,"match_value": string,"name": string,"organization_id": string,"priority"?: number,"project_id"?: string | null
                  }
                  Update: {
                    "client_id"?: string | null,"created_at"?: string,"enabled"?: boolean,"environment_id"?: string | null,"id"?: string,"match_key"?: string | null,"match_type"?: string,"match_value"?: string,"name"?: string,"organization_id"?: string,"priority"?: number,"project_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "classification_rules_client_id_project_id_fkey"
      columns: ["client_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "classification_rules_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "classification_rules_organization_id_environment_id_fkey"
      columns: ["organization_id","environment_id"]
isOneToOne: false
      referencedRelation: "environments"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "classification_rules_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"client_members": {
                  Row: {
                    "client_id": string,"created_at": string,"organization_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"organization_id": string,"user_id": string
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"organization_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "client_members_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "client_members_organization_id_user_id_fkey"
      columns: ["organization_id","user_id"]
isOneToOne: false
      referencedRelation: "organization_members"
      referencedColumns: ["organization_id","user_id"]
    }
                  ]
                },"clients": {
                  Row: {
                    "archived_at": string | null,"color": string,"contact_email": string | null,"contact_name": string | null,"contact_phone": string | null,"created_at": string,"created_by": string | null,"description": string | null,"id": string,"industry": string | null,"name": string,"notes": string | null,"organization_id": string,"tags": (string)[],"updated_at": string,"website": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"color"?: string,"contact_email"?: string | null,"contact_name"?: string | null,"contact_phone"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"id"?: string,"industry"?: string | null,"name": string,"notes"?: string | null,"organization_id": string,"tags"?: (string)[],"updated_at"?: string,"website"?: string | null
                  }
                  Update: {
                    "archived_at"?: string | null,"color"?: string,"contact_email"?: string | null,"contact_name"?: string | null,"contact_phone"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"id"?: string,"industry"?: string | null,"name"?: string,"notes"?: string | null,"organization_id"?: string,"tags"?: (string)[],"updated_at"?: string,"website"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "clients_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"cloud_connections": {
                  Row: {
                    "application_id": string | null,"auth_method": string,"capabilities": NonNullable<Json>,"client_id": string,"consent_verified_at": string | null,"created_at": string,"created_by": string | null,"credential_expires_at": string | null,"credential_updated_at": string | null,"disconnected_at": string | null,"display_name": string,"external_tenant_id": string | null,"external_tenant_name": string | null,"id": string,"is_synthetic": boolean,"last_successful_sync_at": string | null,"last_sync_at": string | null,"last_validated_at": string | null,"new_subscriptions": string,"organization_id": string,"permission_check": Json | null,"provider": string,"shared_application": boolean,"status": string,"status_message": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "application_id"?: string | null,"auth_method": string,"capabilities"?: NonNullable<Json>,"client_id": string,"consent_verified_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"credential_expires_at"?: string | null,"credential_updated_at"?: string | null,"disconnected_at"?: string | null,"display_name": string,"external_tenant_id"?: string | null,"external_tenant_name"?: string | null,"id"?: string,"is_synthetic"?: boolean,"last_successful_sync_at"?: string | null,"last_sync_at"?: string | null,"last_validated_at"?: string | null,"new_subscriptions"?: string,"organization_id": string,"permission_check"?: Json | null,"provider": string,"shared_application"?: boolean,"status"?: string,"status_message"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "application_id"?: string | null,"auth_method"?: string,"capabilities"?: NonNullable<Json>,"client_id"?: string,"consent_verified_at"?: string | null,"created_at"?: string,"created_by"?: string | null,"credential_expires_at"?: string | null,"credential_updated_at"?: string | null,"disconnected_at"?: string | null,"display_name"?: string,"external_tenant_id"?: string | null,"external_tenant_name"?: string | null,"id"?: string,"is_synthetic"?: boolean,"last_successful_sync_at"?: string | null,"last_sync_at"?: string | null,"last_validated_at"?: string | null,"new_subscriptions"?: string,"organization_id"?: string,"permission_check"?: Json | null,"provider"?: string,"shared_application"?: boolean,"status"?: string,"status_message"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cloud_connections_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"cloud_subscriptions": {
                  Row: {
                    "choice": string,"client_id": string,"connection_id": string,"cost_complete_at": string | null,"cost_history_from": string | null,"created_at": string,"display_name": string,"external_id": string,"forecast_read_at": string | null,"id": string,"is_selected": boolean,"last_sync_at": string | null,"offer_type": string | null,"organization_id": string,"provider": string,"state": string | null,"tenant_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "choice"?: string,"client_id": string,"connection_id": string,"cost_complete_at"?: string | null,"cost_history_from"?: string | null,"created_at"?: string,"display_name": string,"external_id": string,"forecast_read_at"?: string | null,"id"?: string,"is_selected"?: boolean,"last_sync_at"?: string | null,"offer_type"?: string | null,"organization_id": string,"provider": string,"state"?: string | null,"tenant_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "choice"?: string,"client_id"?: string,"connection_id"?: string,"cost_complete_at"?: string | null,"cost_history_from"?: string | null,"created_at"?: string,"display_name"?: string,"external_id"?: string,"forecast_read_at"?: string | null,"id"?: string,"is_selected"?: boolean,"last_sync_at"?: string | null,"offer_type"?: string | null,"organization_id"?: string,"provider"?: string,"state"?: string | null,"tenant_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cloud_subscriptions_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "cloud_subscriptions_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"cost_forecasts": {
                  Row: {
                    "client_id": string,"cost": number,"cost_status": string | null,"created_at": string,"currency": string,"id": string,"organization_id": string,"retrieved_at": string,"subscription_id": string,"usage_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"cost": number,"cost_status"?: string | null,"created_at"?: string,"currency": string,"id"?: string,"organization_id": string,"retrieved_at": string,"subscription_id": string,"usage_date": string
                  }
                  Update: {
                    "client_id"?: string,"cost"?: number,"cost_status"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"organization_id"?: string,"retrieved_at"?: string,"subscription_id"?: string,"usage_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_forecasts_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "cost_forecasts_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"cost_records": {
                  Row: {
                    "charge_type": string,"client_id": string,"cost": number,"currency": string,"dedupe_key": string,"id": number,"ingested_at": string,"meter_category": string | null,"organization_id": string,"region": string | null,"resource_external_id": string | null,"resource_group": string | null,"resource_id": string | null,"service_name": string,"source": string,"subscription_id": string,"usage_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "charge_type"?: string,"client_id": string,"cost": number,"currency": string,"dedupe_key": string,"id"?: never,"ingested_at"?: string,"meter_category"?: string | null,"organization_id": string,"region"?: string | null,"resource_external_id"?: string | null,"resource_group"?: string | null,"resource_id"?: string | null,"service_name": string,"source"?: string,"subscription_id": string,"usage_date": string
                  }
                  Update: {
                    "charge_type"?: string,"client_id"?: string,"cost"?: number,"currency"?: string,"dedupe_key"?: string,"id"?: never,"ingested_at"?: string,"meter_category"?: string | null,"organization_id"?: string,"region"?: string | null,"resource_external_id"?: string | null,"resource_group"?: string | null,"resource_id"?: string | null,"service_name"?: string,"source"?: string,"subscription_id"?: string,"usage_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_records_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "cost_records_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "cost_records_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_api_permissions": {
                  Row: {
                    "client_id": string,"connection_id": string,"display_name": string | null,"kind": string,"organization_id": string,"permission_id": string,"read_at": string,"resource_app_id": string | null,"resource_id": string,"value": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"connection_id": string,"display_name"?: string | null,"kind": string,"organization_id": string,"permission_id": string,"read_at": string,"resource_app_id"?: string | null,"resource_id": string,"value"?: string | null
                  }
                  Update: {
                    "client_id"?: string,"connection_id"?: string,"display_name"?: string | null,"kind"?: string,"organization_id"?: string,"permission_id"?: string,"read_at"?: string,"resource_app_id"?: string | null,"resource_id"?: string,"value"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_api_permissions_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_api_permissions_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_changes": {
                  Row: {
                    "action": string,"announced_at": string | null,"area": string,"client_id": string,"connection_id": string,"details": NonNullable<Json>,"detected_at": string,"high_impact": boolean,"id": string,"object_id": string | null,"object_name": string | null,"object_type": string,"organization_id": string,"read_from": string,"target_id": string | null,"target_type": string | null,"tenant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"announced_at"?: string | null,"area": string,"client_id": string,"connection_id": string,"details"?: NonNullable<Json>,"detected_at": string,"high_impact"?: boolean,"id"?: string,"object_id"?: string | null,"object_name"?: string | null,"object_type": string,"organization_id": string,"read_from": string,"target_id"?: string | null,"target_type"?: string | null,"tenant_id": string
                  }
                  Update: {
                    "action"?: string,"announced_at"?: string | null,"area"?: string,"client_id"?: string,"connection_id"?: string,"details"?: NonNullable<Json>,"detected_at"?: string,"high_impact"?: boolean,"id"?: string,"object_id"?: string | null,"object_name"?: string | null,"object_type"?: string,"organization_id"?: string,"read_from"?: string,"target_id"?: string | null,"target_type"?: string | null,"tenant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_changes_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_changes_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_credentials": {
                  Row: {
                    "client_id": string,"connection_id": string,"created_at": string,"credential_key": string,"display_name": string | null,"end_at": string | null,"first_seen_at": string,"id": string,"key_id": string | null,"kind": string,"last_seen_at": string,"not_returned_since": string | null,"object_id": string,"object_type": string,"organization_id": string,"renewed_by_microsoft": boolean,"start_at": string | null,"updated_at": string,"usage": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"connection_id": string,"created_at"?: string,"credential_key": string,"display_name"?: string | null,"end_at"?: string | null,"first_seen_at": string,"id"?: string,"key_id"?: string | null,"kind": string,"last_seen_at": string,"not_returned_since"?: string | null,"object_id": string,"object_type": string,"organization_id": string,"renewed_by_microsoft"?: boolean,"start_at"?: string | null,"updated_at"?: string,"usage"?: string | null
                  }
                  Update: {
                    "client_id"?: string,"connection_id"?: string,"created_at"?: string,"credential_key"?: string,"display_name"?: string | null,"end_at"?: string | null,"first_seen_at"?: string,"id"?: string,"key_id"?: string | null,"kind"?: string,"last_seen_at"?: string,"not_returned_since"?: string | null,"object_id"?: string,"object_type"?: string,"organization_id"?: string,"renewed_by_microsoft"?: boolean,"start_at"?: string | null,"updated_at"?: string,"usage"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_credentials_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_credentials_connection_id_object_type_object_id_fkey"
      columns: ["connection_id","object_type","object_id"]
isOneToOne: false
      referencedRelation: "directory_objects"
      referencedColumns: ["connection_id","object_type","object_id"]
    },{
      foreignKeyName: "directory_credentials_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_link_reads": {
                  Row: {
                    "checked_at": string,"client_id": string,"complete_at": string | null,"connection_id": string,"links": number,"listed_at": string | null,"object_id": string,"object_type": string,"organization_id": string,"read_at": string | null,"reason": string | null,"relation": string,"state": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checked_at": string,"client_id": string,"complete_at"?: string | null,"connection_id": string,"links"?: number,"listed_at"?: string | null,"object_id": string,"object_type": string,"organization_id": string,"read_at"?: string | null,"reason"?: string | null,"relation": string,"state": string
                  }
                  Update: {
                    "checked_at"?: string,"client_id"?: string,"complete_at"?: string | null,"connection_id"?: string,"links"?: number,"listed_at"?: string | null,"object_id"?: string,"object_type"?: string,"organization_id"?: string,"read_at"?: string | null,"reason"?: string | null,"relation"?: string,"state"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_link_reads_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_link_reads_connection_id_object_type_object_id_fkey"
      columns: ["connection_id","object_type","object_id"]
isOneToOne: false
      referencedRelation: "directory_objects"
      referencedColumns: ["connection_id","object_type","object_id"]
    },{
      foreignKeyName: "directory_link_reads_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_links": {
                  Row: {
                    "client_id": string,"connection_id": string,"details": NonNullable<Json>,"first_seen_at": string,"id": string,"link_key": string,"missing_after": string | null,"missing_since": string | null,"object_id": string,"object_type": string,"organization_id": string,"relation": string,"target_id": string | null,"target_type": string | null,"unconfirmed": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"connection_id": string,"details"?: NonNullable<Json>,"first_seen_at": string,"id"?: string,"link_key": string,"missing_after"?: string | null,"missing_since"?: string | null,"object_id": string,"object_type": string,"organization_id": string,"relation": string,"target_id"?: string | null,"target_type"?: string | null,"unconfirmed"?: boolean
                  }
                  Update: {
                    "client_id"?: string,"connection_id"?: string,"details"?: NonNullable<Json>,"first_seen_at"?: string,"id"?: string,"link_key"?: string,"missing_after"?: string | null,"missing_since"?: string | null,"object_id"?: string,"object_type"?: string,"organization_id"?: string,"relation"?: string,"target_id"?: string | null,"target_type"?: string | null,"unconfirmed"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_links_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_links_connection_id_object_type_object_id_fkey"
      columns: ["connection_id","object_type","object_id"]
isOneToOne: false
      referencedRelation: "directory_objects"
      referencedColumns: ["connection_id","object_type","object_id"]
    },{
      foreignKeyName: "directory_links_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_objects": {
                  Row: {
                    "app_id": string | null,"certificates_read_at": string | null,"client_id": string,"connection_id": string,"created_at": string,"display_name": string | null,"first_seen_at": string,"id": string,"last_seen_at": string,"mail": string | null,"missing_since": string | null,"not_returned_since": string | null,"object_id": string,"object_type": string,"organization_id": string,"properties": NonNullable<Json>,"secrets_read_at": string | null,"sub_type": string | null,"tenant_id": string,"updated_at": string,"user_principal_name": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "app_id"?: string | null,"certificates_read_at"?: string | null,"client_id": string,"connection_id": string,"created_at"?: string,"display_name"?: string | null,"first_seen_at": string,"id"?: string,"last_seen_at": string,"mail"?: string | null,"missing_since"?: string | null,"not_returned_since"?: string | null,"object_id": string,"object_type": string,"organization_id": string,"properties"?: NonNullable<Json>,"secrets_read_at"?: string | null,"sub_type"?: string | null,"tenant_id": string,"updated_at"?: string,"user_principal_name"?: string | null
                  }
                  Update: {
                    "app_id"?: string | null,"certificates_read_at"?: string | null,"client_id"?: string,"connection_id"?: string,"created_at"?: string,"display_name"?: string | null,"first_seen_at"?: string,"id"?: string,"last_seen_at"?: string,"mail"?: string | null,"missing_since"?: string | null,"not_returned_since"?: string | null,"object_id"?: string,"object_type"?: string,"organization_id"?: string,"properties"?: NonNullable<Json>,"secrets_read_at"?: string | null,"sub_type"?: string | null,"tenant_id"?: string,"updated_at"?: string,"user_principal_name"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_objects_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_objects_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"directory_read_results": {
                  Row: {
                    "capability": string,"client_id": string,"connection_id": string,"duration_ms": number | null,"job_id": string,"organization_id": string,"requests": number | null,"returned": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "capability": string,"client_id": string,"connection_id": string,"duration_ms"?: number | null,"job_id": string,"organization_id": string,"requests"?: number | null,"returned"?: number | null
                  }
                  Update: {
                    "capability"?: string,"client_id"?: string,"connection_id"?: string,"duration_ms"?: number | null,"job_id"?: string,"organization_id"?: string,"requests"?: number | null,"returned"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "directory_read_results_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "directory_read_results_job_id_fkey"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "directory_read_results_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"environments": {
                  Row: {
                    "color": string,"created_at": string,"id": string,"kind": string,"name": string,"organization_id": string,"sort_order": number
                  }
                  ComputedFields: never
                  Insert: {
                    "color"?: string,"created_at"?: string,"id"?: string,"kind": string,"name": string,"organization_id": string,"sort_order"?: number
                  }
                  Update: {
                    "color"?: string,"created_at"?: string,"id"?: string,"kind"?: string,"name"?: string,"organization_id"?: string,"sort_order"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "environments_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"governance_policies": {
                  Row: {
                    "client_id": string | null,"created_at": string,"enabled": boolean,"id": string,"organization_id": string,"require_budget": boolean,"require_environment": boolean,"require_project": boolean,"required_tags": (string)[],"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id"?: string | null,"created_at"?: string,"enabled"?: boolean,"id"?: string,"organization_id": string,"require_budget"?: boolean,"require_environment"?: boolean,"require_project"?: boolean,"required_tags"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "client_id"?: string | null,"created_at"?: string,"enabled"?: boolean,"id"?: string,"organization_id"?: string,"require_budget"?: boolean,"require_environment"?: boolean,"require_project"?: boolean,"required_tags"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "governance_policies_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "governance_policies_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"health_events": {
                  Row: {
                    "client_id": string,"event_type": string | null,"external_id": string,"health_state": string,"id": string,"impact_end_at": string | null,"impacted_region": string | null,"impacted_service": string | null,"last_observed_at": string,"organization_id": string,"provider_status": string | null,"provider_updated_at": string | null,"resolved_at": string | null,"resource_id": string | null,"source": string,"started_at": string,"subscription_id": string | null,"summary": string | null,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"event_type"?: string | null,"external_id": string,"health_state": string,"id"?: string,"impact_end_at"?: string | null,"impacted_region"?: string | null,"impacted_service"?: string | null,"last_observed_at"?: string,"organization_id": string,"provider_status"?: string | null,"provider_updated_at"?: string | null,"resolved_at"?: string | null,"resource_id"?: string | null,"source": string,"started_at": string,"subscription_id"?: string | null,"summary"?: string | null,"title": string
                  }
                  Update: {
                    "client_id"?: string,"event_type"?: string | null,"external_id"?: string,"health_state"?: string,"id"?: string,"impact_end_at"?: string | null,"impacted_region"?: string | null,"impacted_service"?: string | null,"last_observed_at"?: string,"organization_id"?: string,"provider_status"?: string | null,"provider_updated_at"?: string | null,"resolved_at"?: string | null,"resource_id"?: string | null,"source"?: string,"started_at"?: string,"subscription_id"?: string | null,"summary"?: string | null,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "health_events_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "health_events_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "health_events_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"metric_records": {
                  Row: {
                    "aggregation": string,"bucket_start": string,"client_id": string,"granularity": string,"id": number,"metric": string,"organization_id": string,"resource_id": string,"value": number
                  }
                  ComputedFields: never
                  Insert: {
                    "aggregation": string,"bucket_start": string,"client_id": string,"granularity": string,"id"?: never,"metric": string,"organization_id": string,"resource_id": string,"value": number
                  }
                  Update: {
                    "aggregation"?: string,"bucket_start"?: string,"client_id"?: string,"granularity"?: string,"id"?: never,"metric"?: string,"organization_id"?: string,"resource_id"?: string,"value"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "metric_records_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "metric_records_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"monitor_alert_history": {
                  Row: {
                    "actor_id": string | null,"alert_id": string,"client_id": string,"created_at": string,"event_type": string,"from_status": string | null,"id": string,"note": string | null,"organization_id": string,"to_status": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"alert_id": string,"client_id": string,"created_at"?: string,"event_type": string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id": string,"to_status"?: string | null
                  }
                  Update: {
                    "actor_id"?: string | null,"alert_id"?: string,"client_id"?: string,"created_at"?: string,"event_type"?: string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id"?: string,"to_status"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "monitor_alert_history_client_id_alert_id_fkey"
      columns: ["client_id","alert_id"]
isOneToOne: false
      referencedRelation: "monitor_alerts"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "monitor_alert_history_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"monitor_alerts": {
                  Row: {
                    "alert_rule": string | null,"alert_state": string | null,"assigned_to": string | null,"client_id": string,"condition_resolved_at": string | null,"created_at": string,"description": string | null,"external_id": string,"external_key": string,"first_observed_at": string,"id": string,"last_modified_at": string | null,"last_modified_by": string | null,"monitor_condition": string | null,"monitor_service": string | null,"name": string | null,"not_returned_since": string | null,"observed_at": string,"organization_id": string,"severity": string | null,"signal_type": string | null,"started_at": string | null,"status": string,"status_changed_at": string | null,"subscription_id": string,"target_resource_group": string | null,"target_resource_key": string | null,"target_resource_name": string | null,"target_resource_type": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "alert_rule"?: string | null,"alert_state"?: string | null,"assigned_to"?: string | null,"client_id": string,"condition_resolved_at"?: string | null,"created_at"?: string,"description"?: string | null,"external_id": string,"external_key": string,"first_observed_at": string,"id"?: string,"last_modified_at"?: string | null,"last_modified_by"?: string | null,"monitor_condition"?: string | null,"monitor_service"?: string | null,"name"?: string | null,"not_returned_since"?: string | null,"observed_at": string,"organization_id": string,"severity"?: string | null,"signal_type"?: string | null,"started_at"?: string | null,"status"?: string,"status_changed_at"?: string | null,"subscription_id": string,"target_resource_group"?: string | null,"target_resource_key"?: string | null,"target_resource_name"?: string | null,"target_resource_type"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "alert_rule"?: string | null,"alert_state"?: string | null,"assigned_to"?: string | null,"client_id"?: string,"condition_resolved_at"?: string | null,"created_at"?: string,"description"?: string | null,"external_id"?: string,"external_key"?: string,"first_observed_at"?: string,"id"?: string,"last_modified_at"?: string | null,"last_modified_by"?: string | null,"monitor_condition"?: string | null,"monitor_service"?: string | null,"name"?: string | null,"not_returned_since"?: string | null,"observed_at"?: string,"organization_id"?: string,"severity"?: string | null,"signal_type"?: string | null,"started_at"?: string | null,"status"?: string,"status_changed_at"?: string | null,"subscription_id"?: string,"target_resource_group"?: string | null,"target_resource_key"?: string | null,"target_resource_name"?: string | null,"target_resource_type"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "monitor_alerts_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "monitor_alerts_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"notification_preferences": {
                  Row: {
                    "category": string,"email": boolean,"in_app": boolean,"organization_id": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"email"?: boolean,"in_app"?: boolean,"organization_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "category"?: string,"email"?: boolean,"in_app"?: boolean,"organization_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notification_preferences_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"notifications": {
                  Row: {
                    "body": string | null,"category": string,"client_id": string | null,"created_at": string,"dedupe_key": string,"id": string,"link_path": string | null,"organization_id": string,"permission": string | null,"read_at": string | null,"severity": string,"title": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: string | null,"category": string,"client_id"?: string | null,"created_at"?: string,"dedupe_key": string,"id"?: string,"link_path"?: string | null,"organization_id": string,"permission"?: string | null,"read_at"?: string | null,"severity": string,"title": string,"user_id": string
                  }
                  Update: {
                    "body"?: string | null,"category"?: string,"client_id"?: string | null,"created_at"?: string,"dedupe_key"?: string,"id"?: string,"link_path"?: string | null,"organization_id"?: string,"permission"?: string | null,"read_at"?: string | null,"severity"?: string,"title"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "notifications_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_invitations": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"client_access": string,"client_ids": (string)[],"created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"organization_id": string,"revoked_at": string | null,"role": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"client_access"?: string,"client_ids"?: (string)[],"created_at"?: string,"email": string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"organization_id": string,"revoked_at"?: string | null,"role": string,"token_hash": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"client_access"?: string,"client_ids"?: (string)[],"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"organization_id"?: string,"revoked_at"?: string | null,"role"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_invitations_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_members": {
                  Row: {
                    "client_access": string,"created_at": string,"organization_id": string,"role": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_access"?: string,"created_at"?: string,"organization_id": string,"role": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "client_access"?: string,"created_at"?: string,"organization_id"?: string,"role"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_members_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "created_at": string,"created_by": string | null,"default_currency": string,"id": string,"is_demo": boolean,"name": string,"settings": NonNullable<Json>,"timezone": string,"type": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"default_currency"?: string,"id"?: string,"is_demo"?: boolean,"name": string,"settings"?: NonNullable<Json>,"timezone"?: string,"type"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"default_currency"?: string,"id"?: string,"is_demo"?: boolean,"name"?: string,"settings"?: NonNullable<Json>,"timezone"?: string,"type"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "avatar_path": string | null,"created_at": string,"currency": string,"default_organization_id": string | null,"email": string,"full_name": string | null,"id": string,"onboarding_completed_at": string | null,"theme": string,"timezone": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_path"?: string | null,"created_at"?: string,"currency"?: string,"default_organization_id"?: string | null,"email": string,"full_name"?: string | null,"id": string,"onboarding_completed_at"?: string | null,"theme"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Update: {
                    "avatar_path"?: string | null,"created_at"?: string,"currency"?: string,"default_organization_id"?: string | null,"email"?: string,"full_name"?: string | null,"id"?: string,"onboarding_completed_at"?: string | null,"theme"?: string,"timezone"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profiles_default_org_fk"
      columns: ["default_organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"projects": {
                  Row: {
                    "archived_at": string | null,"client_id": string,"color": string,"created_at": string,"description": string | null,"id": string,"name": string,"organization_id": string,"owner_name": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"client_id": string,"color"?: string,"created_at"?: string,"description"?: string | null,"id"?: string,"name": string,"organization_id": string,"owner_name"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"client_id"?: string,"color"?: string,"created_at"?: string,"description"?: string | null,"id"?: string,"name"?: string,"organization_id"?: string,"owner_name"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "projects_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"provider_activity_events": {
                  Row: {
                    "caller": string | null,"category": string | null,"client_id": string,"connection_id": string,"correlation_id": string | null,"event_time": string,"external_event_id": string,"id": string,"ingested_at": string,"level": string | null,"operation_name": string,"organization_id": string,"resource_external_id": string | null,"resource_id": string | null,"status": string | null,"subscription_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "caller"?: string | null,"category"?: string | null,"client_id": string,"connection_id": string,"correlation_id"?: string | null,"event_time": string,"external_event_id": string,"id"?: string,"ingested_at"?: string,"level"?: string | null,"operation_name": string,"organization_id": string,"resource_external_id"?: string | null,"resource_id"?: string | null,"status"?: string | null,"subscription_id": string
                  }
                  Update: {
                    "caller"?: string | null,"category"?: string | null,"client_id"?: string,"connection_id"?: string,"correlation_id"?: string | null,"event_time"?: string,"external_event_id"?: string,"id"?: string,"ingested_at"?: string,"level"?: string | null,"operation_name"?: string,"organization_id"?: string,"resource_external_id"?: string | null,"resource_id"?: string | null,"status"?: string | null,"subscription_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "provider_activity_events_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "provider_activity_events_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "provider_activity_events_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"provider_records": {
                  Row: {
                    "client_id": string,"created_at": string,"data": NonNullable<Json>,"external_id": string,"external_key": string,"first_observed_at": string,"id": string,"not_returned_since": string | null,"observed_at": string,"organization_id": string,"provider_time": string | null,"resource_key": string | null,"source": string,"state": string | null,"subscription_id": string,"title": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"data"?: NonNullable<Json>,"external_id": string,"external_key": string,"first_observed_at": string,"id"?: string,"not_returned_since"?: string | null,"observed_at": string,"organization_id": string,"provider_time"?: string | null,"resource_key"?: string | null,"source": string,"state"?: string | null,"subscription_id": string,"title"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"data"?: NonNullable<Json>,"external_id"?: string,"external_key"?: string,"first_observed_at"?: string,"id"?: string,"not_returned_since"?: string | null,"observed_at"?: string,"organization_id"?: string,"provider_time"?: string | null,"resource_key"?: string | null,"source"?: string,"state"?: string | null,"subscription_id"?: string,"title"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "provider_records_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "provider_records_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"recommendation_history": {
                  Row: {
                    "actor_id": string | null,"client_id": string,"created_at": string,"event_type": string,"from_status": string | null,"id": string,"note": string | null,"organization_id": string,"recommendation_id": string,"to_status": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"client_id": string,"created_at"?: string,"event_type": string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id": string,"recommendation_id": string,"to_status"?: string | null
                  }
                  Update: {
                    "actor_id"?: string | null,"client_id"?: string,"created_at"?: string,"event_type"?: string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id"?: string,"recommendation_id"?: string,"to_status"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "recommendation_history_client_id_recommendation_id_fkey"
      columns: ["client_id","recommendation_id"]
isOneToOne: false
      referencedRelation: "recommendations"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "recommendation_history_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"recommendations": {
                  Row: {
                    "advisor_annual_savings_amount": number | null,"advisor_savings_amount": number | null,"assigned_to": string | null,"category": string | null,"client_id": string,"confidence": string | null,"created_at": string,"dedupe_key": string,"estimated_monthly_savings": number | null,"evidence": NonNullable<Json>,"explanation": string | null,"external_id": string | null,"first_detected_at": string,"id": string,"is_current": boolean | null,"last_evaluated_at": string,"legacy": Json | null,"limitations": string | null,"organization_id": string,"priority": string | null,"provider_identity": string | null,"provider_status": string | null,"provider_status_at": string | null,"recommended_action": string | null,"resource_id": string | null,"retired_at": string | null,"retired_reason": string | null,"rule_id": string,"savings_currency": string | null,"sources": (string)[],"status": string,"status_note": string | null,"subscription_id": string | null,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "advisor_annual_savings_amount"?: number | null,"advisor_savings_amount"?: number | null,"assigned_to"?: string | null,"category"?: string | null,"client_id": string,"confidence"?: string | null,"created_at"?: string,"dedupe_key": string,"estimated_monthly_savings"?: number | null,"evidence"?: NonNullable<Json>,"explanation"?: string | null,"external_id"?: string | null,"first_detected_at"?: string,"id"?: string,"is_current"?: never,"last_evaluated_at"?: string,"legacy"?: Json | null,"limitations"?: string | null,"organization_id": string,"priority"?: string | null,"provider_identity"?: string | null,"provider_status"?: string | null,"provider_status_at"?: string | null,"recommended_action"?: string | null,"resource_id"?: string | null,"retired_at"?: string | null,"retired_reason"?: string | null,"rule_id": string,"savings_currency"?: string | null,"sources"?: (string)[],"status"?: string,"status_note"?: string | null,"subscription_id"?: string | null,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "advisor_annual_savings_amount"?: number | null,"advisor_savings_amount"?: number | null,"assigned_to"?: string | null,"category"?: string | null,"client_id"?: string,"confidence"?: string | null,"created_at"?: string,"dedupe_key"?: string,"estimated_monthly_savings"?: number | null,"evidence"?: NonNullable<Json>,"explanation"?: string | null,"external_id"?: string | null,"first_detected_at"?: string,"id"?: string,"is_current"?: never,"last_evaluated_at"?: string,"legacy"?: Json | null,"limitations"?: string | null,"organization_id"?: string,"priority"?: string | null,"provider_identity"?: string | null,"provider_status"?: string | null,"provider_status_at"?: string | null,"recommended_action"?: string | null,"resource_id"?: string | null,"retired_at"?: string | null,"retired_reason"?: string | null,"rule_id"?: string,"savings_currency"?: string | null,"sources"?: (string)[],"status"?: string,"status_note"?: string | null,"subscription_id"?: string | null,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "recommendations_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "recommendations_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "recommendations_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"reports": {
                  Row: {
                    "client_id": string | null,"date_from": string,"date_to": string,"format": string,"generated_at": string,"generated_by": string,"id": string,"organization_id": string,"report_type": string,"scope": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id"?: string | null,"date_from": string,"date_to": string,"format"?: string,"generated_at"?: string,"generated_by": string,"id"?: string,"organization_id": string,"report_type": string,"scope"?: NonNullable<Json>
                  }
                  Update: {
                    "client_id"?: string | null,"date_from"?: string,"date_to"?: string,"format"?: string,"generated_at"?: string,"generated_by"?: string,"id"?: string,"organization_id"?: string,"report_type"?: string,"scope"?: NonNullable<Json>
                  }
                  Relationships: [
                    {
      foreignKeyName: "reports_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "reports_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"resource_changes": {
                  Row: {
                    "actor": string | null,"change_type": string,"client_id": string,"detected_at": string,"diff": NonNullable<Json>,"id": string,"organization_id": string,"provider_event_at": string | null,"resource_id": string | null,"resource_name": string,"resource_type": string | null,"source": string,"summary": string,"sync_job_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor"?: string | null,"change_type": string,"client_id": string,"detected_at"?: string,"diff"?: NonNullable<Json>,"id"?: string,"organization_id": string,"provider_event_at"?: string | null,"resource_id"?: string | null,"resource_name": string,"resource_type"?: string | null,"source": string,"summary": string,"sync_job_id"?: string | null
                  }
                  Update: {
                    "actor"?: string | null,"change_type"?: string,"client_id"?: string,"detected_at"?: string,"diff"?: NonNullable<Json>,"id"?: string,"organization_id"?: string,"provider_event_at"?: string | null,"resource_id"?: string | null,"resource_name"?: string,"resource_type"?: string | null,"source"?: string,"summary"?: string,"sync_job_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "resource_changes_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resource_changes_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "resource_changes_sync_job_fkey"
      columns: ["organization_id","sync_job_id"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"resource_relationships": {
                  Row: {
                    "client_id": string,"created_at": string,"created_by": string | null,"evidence": string | null,"id": string,"organization_id": string,"origin": string,"relation_type": string,"source_resource_id": string,"target_resource_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"created_by"?: string | null,"evidence"?: string | null,"id"?: string,"organization_id": string,"origin": string,"relation_type": string,"source_resource_id": string,"target_resource_id": string
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"created_by"?: string | null,"evidence"?: string | null,"id"?: string,"organization_id"?: string,"origin"?: string,"relation_type"?: string,"source_resource_id"?: string,"target_resource_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "resource_relationships_client_id_source_resource_id_fkey"
      columns: ["client_id","source_resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resource_relationships_client_id_target_resource_id_fkey"
      columns: ["client_id","target_resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resource_relationships_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"resources": {
                  Row: {
                    "category": string,"client_id": string,"config_hash": string | null,"connection_id": string,"created_at": string,"deleted_at": string | null,"environment_id": string | null,"environment_source": string,"external_id": string,"external_id_key": string | null,"first_seen_at": string,"health_checked_at": string | null,"health_state": string,"id": string,"kind": string | null,"last_seen_at": string,"last_synced_at": string,"metrics_attempted_at": string | null,"metrics_collected_at": string | null,"metrics_status": string | null,"missing_since": string | null,"name": string,"organization_id": string,"project_id": string | null,"project_source": string,"properties": NonNullable<Json>,"provider": string,"provider_type": string,"region": string | null,"resource_group": string | null,"sku": string | null,"status": string | null,"subscription_id": string,"tags": NonNullable<Json>,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"client_id": string,"config_hash"?: string | null,"connection_id": string,"created_at"?: string,"deleted_at"?: string | null,"environment_id"?: string | null,"environment_source"?: string,"external_id": string,"external_id_key"?: never,"first_seen_at"?: string,"health_checked_at"?: string | null,"health_state"?: string,"id"?: string,"kind"?: string | null,"last_seen_at"?: string,"last_synced_at"?: string,"metrics_attempted_at"?: string | null,"metrics_collected_at"?: string | null,"metrics_status"?: string | null,"missing_since"?: string | null,"name": string,"organization_id": string,"project_id"?: string | null,"project_source"?: string,"properties"?: NonNullable<Json>,"provider": string,"provider_type": string,"region"?: string | null,"resource_group"?: string | null,"sku"?: string | null,"status"?: string | null,"subscription_id": string,"tags"?: NonNullable<Json>,"updated_at"?: string
                  }
                  Update: {
                    "category"?: string,"client_id"?: string,"config_hash"?: string | null,"connection_id"?: string,"created_at"?: string,"deleted_at"?: string | null,"environment_id"?: string | null,"environment_source"?: string,"external_id"?: string,"external_id_key"?: never,"first_seen_at"?: string,"health_checked_at"?: string | null,"health_state"?: string,"id"?: string,"kind"?: string | null,"last_seen_at"?: string,"last_synced_at"?: string,"metrics_attempted_at"?: string | null,"metrics_collected_at"?: string | null,"metrics_status"?: string | null,"missing_since"?: string | null,"name"?: string,"organization_id"?: string,"project_id"?: string | null,"project_source"?: string,"properties"?: NonNullable<Json>,"provider"?: string,"provider_type"?: string,"region"?: string | null,"resource_group"?: string | null,"sku"?: string | null,"status"?: string | null,"subscription_id"?: string,"tags"?: NonNullable<Json>,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "resources_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resources_client_id_project_id_fkey"
      columns: ["client_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resources_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "resources_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "resources_organization_id_environment_id_fkey"
      columns: ["organization_id","environment_id"]
isOneToOne: false
      referencedRelation: "environments"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"saved_views": {
                  Row: {
                    "created_at": string,"id": string,"name": string,"organization_id": string,"page": string,"state": NonNullable<Json>,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"name": string,"organization_id": string,"page": string,"state": NonNullable<Json>,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"name"?: string,"organization_id"?: string,"page"?: string,"state"?: NonNullable<Json>,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "saved_views_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"secure_scores": {
                  Row: {
                    "client_id": string,"controls": NonNullable<Json>,"controls_complete": boolean,"created_at": string,"display_name": string | null,"external_id": string,"id": string,"not_returned_since": string | null,"observed_at": string,"organization_id": string,"percentage": number | null,"score_current": number | null,"score_max": number | null,"score_name": string,"subscription_id": string,"updated_at": string,"weight": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"controls"?: NonNullable<Json>,"controls_complete"?: boolean,"created_at"?: string,"display_name"?: string | null,"external_id": string,"id"?: string,"not_returned_since"?: string | null,"observed_at": string,"organization_id": string,"percentage"?: number | null,"score_current"?: number | null,"score_max"?: number | null,"score_name": string,"subscription_id": string,"updated_at"?: string,"weight"?: number | null
                  }
                  Update: {
                    "client_id"?: string,"controls"?: NonNullable<Json>,"controls_complete"?: boolean,"created_at"?: string,"display_name"?: string | null,"external_id"?: string,"id"?: string,"not_returned_since"?: string | null,"observed_at"?: string,"organization_id"?: string,"percentage"?: number | null,"score_current"?: number | null,"score_max"?: number | null,"score_name"?: string,"subscription_id"?: string,"updated_at"?: string,"weight"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "secure_scores_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "secure_scores_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"security_finding_history": {
                  Row: {
                    "actor_id": string | null,"client_id": string,"created_at": string,"event_type": string,"finding_id": string,"from_status": string | null,"id": string,"note": string | null,"organization_id": string,"to_status": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"client_id": string,"created_at"?: string,"event_type": string,"finding_id": string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id": string,"to_status"?: string | null
                  }
                  Update: {
                    "actor_id"?: string | null,"client_id"?: string,"created_at"?: string,"event_type"?: string,"finding_id"?: string,"from_status"?: string | null,"id"?: string,"note"?: string | null,"organization_id"?: string,"to_status"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "security_finding_history_client_id_finding_id_fkey"
      columns: ["client_id","finding_id"]
isOneToOne: false
      referencedRelation: "security_findings"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "security_finding_history_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"security_findings": {
                  Row: {
                    "assigned_to": string | null,"client_id": string,"created_at": string,"dedupe_key": string,"description": string | null,"evidence": NonNullable<Json>,"external_id": string | null,"first_detected_at": string,"id": string,"is_current": boolean | null,"last_observed_at": string,"legacy": Json | null,"organization_id": string,"portal_url": string | null,"provider_identity": string | null,"provider_status": string | null,"provider_status_at": string | null,"remediation": string | null,"resolved_at": string | null,"resource_id": string | null,"retired_at": string | null,"retired_reason": string | null,"risk": string | null,"rule_id": string,"severity": string | null,"source": string,"status": string,"status_note": string | null,"subscription_id": string | null,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_to"?: string | null,"client_id": string,"created_at"?: string,"dedupe_key": string,"description"?: string | null,"evidence"?: NonNullable<Json>,"external_id"?: string | null,"first_detected_at"?: string,"id"?: string,"is_current"?: never,"last_observed_at"?: string,"legacy"?: Json | null,"organization_id": string,"portal_url"?: string | null,"provider_identity"?: string | null,"provider_status"?: string | null,"provider_status_at"?: string | null,"remediation"?: string | null,"resolved_at"?: string | null,"resource_id"?: string | null,"retired_at"?: string | null,"retired_reason"?: string | null,"risk"?: string | null,"rule_id": string,"severity"?: string | null,"source": string,"status"?: string,"status_note"?: string | null,"subscription_id"?: string | null,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "assigned_to"?: string | null,"client_id"?: string,"created_at"?: string,"dedupe_key"?: string,"description"?: string | null,"evidence"?: NonNullable<Json>,"external_id"?: string | null,"first_detected_at"?: string,"id"?: string,"is_current"?: never,"last_observed_at"?: string,"legacy"?: Json | null,"organization_id"?: string,"portal_url"?: string | null,"provider_identity"?: string | null,"provider_status"?: string | null,"provider_status_at"?: string | null,"remediation"?: string | null,"resolved_at"?: string | null,"resource_id"?: string | null,"retired_at"?: string | null,"retired_reason"?: string | null,"risk"?: string | null,"rule_id"?: string,"severity"?: string | null,"source"?: string,"status"?: string,"status_note"?: string | null,"subscription_id"?: string | null,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "security_findings_client_id_resource_id_fkey"
      columns: ["client_id","resource_id"]
isOneToOne: false
      referencedRelation: "resources"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "security_findings_client_id_subscription_id_fkey"
      columns: ["client_id","subscription_id"]
isOneToOne: false
      referencedRelation: "cloud_subscriptions"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "security_findings_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                },"sync_job_events": {
                  Row: {
                    "created_at": string,"data": NonNullable<Json>,"id": number,"job_id": string,"level": string,"message": string,"organization_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"data"?: NonNullable<Json>,"id"?: never,"job_id": string,"level": string,"message": string,"organization_id": string
                  }
                  Update: {
                    "created_at"?: string,"data"?: NonNullable<Json>,"id"?: never,"job_id"?: string,"level"?: string,"message"?: string,"organization_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sync_job_events_job_fkey"
      columns: ["organization_id","job_id"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["organization_id","id"]
    },{
      foreignKeyName: "sync_job_events_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"sync_jobs": {
                  Row: {
                    "attempts": number,"capability_results": NonNullable<Json>,"claim_generation": number,"client_id": string,"connection_id": string,"created_at": string,"error_summary": string | null,"finish_seq": number | null,"finished_at": string | null,"follow_up_capabilities": (string)[] | null,"follow_up_check_after": string | null,"follow_up_depth": number,"follow_up_note": string | null,"follow_up_of": string | null,"follow_up_rounds": number,"follow_up_state": string | null,"follow_up_wait_seconds": number | null,"heartbeat_at": string | null,"id": string,"kind": string,"locked_at": string | null,"locked_by": string | null,"max_attempts": number,"organization_id": string,"priority": number,"progress": number,"requested_by": string | null,"retry_capabilities": (string)[] | null,"run_after": string,"scoped": boolean,"stage": string | null,"started_at": string | null,"stats": NonNullable<Json>,"status": string,"trigger": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"capability_results"?: NonNullable<Json>,"claim_generation"?: number,"client_id": string,"connection_id": string,"created_at"?: string,"error_summary"?: string | null,"finish_seq"?: number | null,"finished_at"?: string | null,"follow_up_capabilities"?: (string)[] | null,"follow_up_check_after"?: string | null,"follow_up_depth"?: number,"follow_up_note"?: string | null,"follow_up_of"?: string | null,"follow_up_rounds"?: number,"follow_up_state"?: string | null,"follow_up_wait_seconds"?: number | null,"heartbeat_at"?: string | null,"id"?: string,"kind": string,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"organization_id": string,"priority"?: number,"progress"?: number,"requested_by"?: string | null,"retry_capabilities"?: (string)[] | null,"run_after"?: string,"scoped"?: boolean,"stage"?: string | null,"started_at"?: string | null,"stats"?: NonNullable<Json>,"status"?: string,"trigger": string
                  }
                  Update: {
                    "attempts"?: number,"capability_results"?: NonNullable<Json>,"claim_generation"?: number,"client_id"?: string,"connection_id"?: string,"created_at"?: string,"error_summary"?: string | null,"finish_seq"?: number | null,"finished_at"?: string | null,"follow_up_capabilities"?: (string)[] | null,"follow_up_check_after"?: string | null,"follow_up_depth"?: number,"follow_up_note"?: string | null,"follow_up_of"?: string | null,"follow_up_rounds"?: number,"follow_up_state"?: string | null,"follow_up_wait_seconds"?: number | null,"heartbeat_at"?: string | null,"id"?: string,"kind"?: string,"locked_at"?: string | null,"locked_by"?: string | null,"max_attempts"?: number,"organization_id"?: string,"priority"?: number,"progress"?: number,"requested_by"?: string | null,"retry_capabilities"?: (string)[] | null,"run_after"?: string,"scoped"?: boolean,"stage"?: string | null,"started_at"?: string | null,"stats"?: NonNullable<Json>,"status"?: string,"trigger"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sync_jobs_client_id_connection_id_fkey"
      columns: ["client_id","connection_id"]
isOneToOne: false
      referencedRelation: "cloud_connections"
      referencedColumns: ["client_id","id"]
    },{
      foreignKeyName: "sync_jobs_follow_up_of_fkey"
      columns: ["follow_up_of"]
isOneToOne: false
      referencedRelation: "sync_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sync_jobs_organization_id_client_id_fkey"
      columns: ["organization_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organization_id","id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "accept_invitation":
{ Args: { "p_token": string }; Returns: {
              "organization_id": string,"outcome": string
            }[]
                           },
"accept_terms":
{ Args: { "p_version": string }; Returns: undefined
                           },
"account_auth_methods":
{ Args: Record<PropertyKey, never>; Returns: {
              "email_confirmed": boolean,"has_password": boolean,"providers": (string)[]
            }[]
                           },
"account_deletion_check":
{ Args: Record<PropertyKey, never>; Returns: {
              "blocking": boolean,"name": string,"organization_id": string,"other_members": number
            }[]
                           },
"apply_classification":
{ Args: { "p_assignments": Json }; Returns: number
                           },
"apply_retention":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"avatar_orphans":
{ Args: { "p_grace_seconds": number,"p_limit"?: number }; Returns: {
              "name": string
            }[]
                           },
"azure_consent_begin":
{ Args: { "p_actor": string,"p_connection_id": string,"p_nonce_hash": string,"p_session_id": string,"p_state_hash": string }; Returns: undefined
                           },
"azure_consent_lookup":
{ Args: { "p_actor": string,"p_session_id": string,"p_state_hash": string }; Returns: {
              "connection_id": string,"nonce_hash": string,"phase": string,"tenant_id": string
            }[]
                           },
"azure_consent_verified":
{ Args: { "p_actor": string,"p_next_state_hash": string,"p_session_id": string,"p_state_hash": string,"p_subject": string,"p_subscription_ids": (string)[],"p_tenant_id": string }; Returns: undefined
                           },
"can_create_connection":
{ Args: { "p_client": string }; Returns: boolean
                           },
"can_manage_connection":
{ Args: { "p_connection_id": string }; Returns: boolean
                           },
"check_rate_limit":
{ Args: { "p_action": string,"p_limit"?: number,"p_window_seconds"?: number }; Returns: boolean
                           },
"check_request":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"check_worker_scope":
{ Args: { "p_connection_id": string }; Returns: undefined
                           },
"choose_subscriptions":
{ Args: { "p_connection_id": string,"p_monitored": (string)[],"p_new_subscriptions": string,"p_seen": Json,"p_seen_new_subscriptions": string }; Returns: number
                           },
"claim_maintenance_turn":
{ Args: Record<PropertyKey, never>; Returns: Record<string, unknown>
                           },
"claim_notification_emails":
{ Args: { "p_limit"?: number }; Returns: {
              "attempts": number,"body": string,"category": string,"id": string,"link_path": string,"organization_name": string,"recipient": string,"severity": string,"title": string
            }[]
                           },
"claim_sync_job":
{ Args: { "p_contract": number,"p_worker": string }; Returns: {
              "attempts": number,
"capability_results": NonNullable<Json>,
"claim_generation": number,
"client_id": string,
"connection_id": string,
"created_at": string,
"error_summary": string | null,
"finish_seq": number | null,
"finished_at": string | null,
"follow_up_capabilities": (string)[] | null,
"follow_up_check_after": string | null,
"follow_up_depth": number,
"follow_up_note": string | null,
"follow_up_of": string | null,
"follow_up_rounds": number,
"follow_up_state": string | null,
"follow_up_wait_seconds": number | null,
"heartbeat_at": string | null,
"id": string,
"kind": string,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"organization_id": string,
"priority": number,
"progress": number,
"requested_by": string | null,
"retry_capabilities": (string)[] | null,
"run_after": string,
"scoped": boolean,
"stage": string | null,
"started_at": string | null,
"stats": NonNullable<Json>,
"status": string,
"trigger": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "sync_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"claim_sync_job_scoped":
{ Args: { "p_connection_id": string,"p_contract": number,"p_worker": string }; Returns: {
              "attempts": number,
"capability_results": NonNullable<Json>,
"claim_generation": number,
"client_id": string,
"connection_id": string,
"created_at": string,
"error_summary": string | null,
"finish_seq": number | null,
"finished_at": string | null,
"follow_up_capabilities": (string)[] | null,
"follow_up_check_after": string | null,
"follow_up_depth": number,
"follow_up_note": string | null,
"follow_up_of": string | null,
"follow_up_rounds": number,
"follow_up_state": string | null,
"follow_up_wait_seconds": number | null,
"heartbeat_at": string | null,
"id": string,
"kind": string,
"locked_at": string | null,
"locked_by": string | null,
"max_attempts": number,
"organization_id": string,
"priority": number,
"progress": number,
"requested_by": string | null,
"retry_capabilities": (string)[] | null,
"run_after": string,
"scoped": boolean,
"stage": string | null,
"started_at": string | null,
"stats": NonNullable<Json>,
"status": string,
"trigger": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "sync_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"complete_consent_connection":
{ Args: { "p_actor": string,"p_session_id": string,"p_state_hash": string,"p_status_message": string,"p_subscription_ids": (string)[] }; Returns: {
              "connection_id": string,"tenant_id": string
            }[]
                           },
"complete_notification_email":
{ Args: { "p_error"?: string,"p_id": string,"p_ok": boolean }; Returns: undefined
                           },
"connect_shared_application":
{ Args: { "p_auth_tag": string,"p_ciphertext": string,"p_display_name": string,"p_id": string,"p_iv": string,"p_key_version": number,"p_source": string,"p_source_revision": number }; Returns: string
                           },
"connection_sync_states":
{ Args: { "p_client"?: string,"p_org": string }; Returns: Json
                           },
"cost_summary":
{ Args: { "p_client"?: string,"p_environment"?: string,"p_from": string,"p_group": string,"p_org": string,"p_project"?: string,"p_provider"?: string,"p_subscription"?: string,"p_to": string }; Returns: {
              "amount": number,"currency": string,"key": string,"label": string,"resource_count": number
            }[]
                           },
"create_graph_connection":
{ Args: { "p_application_id": string,"p_auth_tag": string,"p_ciphertext": string,"p_client": string,"p_display_name": string,"p_expires_at"?: string,"p_id": string,"p_iv": string,"p_key_version": number,"p_tenant_id": string }; Returns: string
                           },
"create_notification":
{ Args: { "p_body": string,"p_category": string,"p_client": string,"p_dedupe_key": string,"p_link": string,"p_org": string,"p_permission": string,"p_severity": string,"p_title": string }; Returns: number
                           },
"create_organization":
{ Args: { "p_is_demo"?: boolean,"p_name": string,"p_type"?: string }; Returns: string
                           },
"create_service_principal_connection":
{ Args: { "p_application_id": string,"p_auth_tag": string,"p_ciphertext": string,"p_client": string,"p_display_name": string,"p_expires_at"?: string,"p_id": string,"p_iv": string,"p_key_version": number,"p_subscription_count"?: number,"p_tenant_id": string }; Returns: string
                           },
"current_permissions":
{ Args: { "p_org": string }; Returns: (string)[]
                           },
"current_session":
{ Args: Record<PropertyKey, never>; Returns: {
              "aal": string,"session_id": string
            }[]
                           },
"delete_own_account":
{ Args: { "p_confirm_email": string }; Returns: undefined
                           },
"directory_application_search":
{ Args: { "p_limit"?: number,"p_org": string,"p_query": string }; Returns: Json
                           },
"directory_azure_identities":
{ Args: { "p_client": string,"p_resource_ids": (string)[] }; Returns: Json
                           },
"directory_change_list":
{ Args: { "p_action"?: string,"p_area"?: string,"p_client"?: string,"p_connection"?: string,"p_from"?: string,"p_high_impact"?: boolean,"p_limit"?: number,"p_object_id"?: string,"p_offset"?: number,"p_org": string,"p_query"?: string,"p_to"?: string }; Returns: Json
                           },
"directory_checks":
{ Args: { "p_client"?: string,"p_org": string }; Returns: Json
                           },
"directory_credential_alerts":
{ Args: { "p_client"?: string,"p_org": string }; Returns: Json
                           },
"directory_expired_applications":
{ Args: { "p_client"?: string,"p_limit"?: number,"p_offset"?: number,"p_org": string }; Returns: Json
                           },
"directory_findings":
{ Args: { "p_check": string,"p_client"?: string,"p_connection"?: string,"p_limit"?: number,"p_offset"?: number,"p_org": string }; Returns: Json
                           },
"directory_names":
{ Args: { "p_client": string,"p_object_ids": (string)[] }; Returns: {
              "connection_id": string,"display_name": string,"last_seen_at": string,"not_returned_since": string,"object_id": string,"object_type": string,"sub_type": string,"tenant_id": string,"user_principal_name": string
            }[]
                           },
"directory_object":
{ Args: { "p_connection": string,"p_object_id": string,"p_type": string }; Returns: Json
                           },
"directory_relations":
{ Args: { "p_connection": string,"p_limit"?: number,"p_object_id"?: string,"p_offset"?: number,"p_query"?: string,"p_relation": string,"p_target_id"?: string }; Returns: Json
                           },
"directory_search":
{ Args: { "p_connection": string,"p_filter"?: string,"p_limit"?: number,"p_offset"?: number,"p_query"?: string,"p_type": string }; Returns: Json
                           },
"directory_summary":
{ Args: { "p_client"?: string,"p_org": string }; Returns: Json
                           },
"enqueue_scheduled_syncs":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"get_connection_credential":
{ Args: { "p_connection_id": string }; Returns: {
              "auth_tag": string,"ciphertext": string,"iv": string,"key_version": number
            }[]
                           },
"get_shareable_credential":
{ Args: { "p_actor": string,"p_connection_id": string,"p_session_id": string }; Returns: {
              "auth_tag": string,"ciphertext": string,"iv": string,"key_version": number,"revision": number
            }[]
                           },
"inventory_facets":
{ Args: { "p_client"?: string,"p_environment"?: string,"p_org": string,"p_project"?: string,"p_subscription"?: string }; Returns: {
              "count": number,"facet": string,"value": string
            }[]
                           },
"latest_metric_times":
{ Args: { "p_client"?: string,"p_org": string,"p_since": string }; Returns: {
              "bucket_start": string,"resource_id": string
            }[]
                           },
"list_credentials_for_rotation":
{ Args: { "p_current_version": number }; Returns: {
              "auth_tag": string,"ciphertext": string,"connection_id": string,"iv": string,"key_version": number,"revision": number
            }[]
                           },
"mfa_status":
{ Args: Record<PropertyKey, never>; Returns: {
              "aal": string,"has_verified_factor": boolean,"mfa_required": boolean,"real_memberships": number
            }[]
                           },
"my_security_activity":
{ Args: { "p_limit"?: number }; Returns: {
              "action": string,"ip": string,"occurred_at": string
            }[]
                           },
"my_sessions":
{ Args: Record<PropertyKey, never>; Returns: {
              "aal": string,"created_at": string,"id": string,"ip": string,"is_current": boolean,"last_active_at": string,"user_agent": string
            }[]
                           },
"notify_expiring_credentials":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"record_connection_check":
{ Args: { "p_actor": string,"p_capabilities": Json,"p_connection_id": string }; Returns: undefined
                           },
"record_connection_subscriptions":
{ Args: { "p_actor": string,"p_connection_id": string,"p_subscriptions": Json }; Returns: number
                           },
"record_permission_check":
{ Args: { "p_actor": string,"p_check": Json,"p_connection_id": string }; Returns: undefined
                           },
"recover_stale_sync_jobs":
{ Args: { "p_stale_seconds"?: number }; Returns: number
                           },
"recover_stale_sync_jobs_scoped":
{ Args: { "p_connection_id": string,"p_stale_seconds"?: number }; Returns: number
                           },
"refresh_maintenance_turns":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"replace_connection_credential":
{ Args: { "p_auth_tag": string,"p_ciphertext": string,"p_connection_id": string,"p_expires_at"?: string,"p_iv": string,"p_key_version": number }; Returns: undefined
                           },
"replace_shared_credential":
{ Args: { "p_auth_tag": string,"p_ciphertext": string,"p_connection_id": string,"p_expires_at"?: string,"p_iv": string,"p_key_version": number,"p_other_auth_tag": string,"p_other_ciphertext": string,"p_other_id": string,"p_other_iv": string,"p_other_key_version": number,"p_other_updated_at": string,"p_updated_at": string }; Returns: undefined
                           },
"request_sync":
{ Args: { "p_connection_id": string,"p_kind"?: string }; Returns: string
                           },
"reset_demo_workspace":
{ Args: { "p_org": string }; Returns: undefined
                           },
"resource_cost_breakdown":
{ Args: { "p_client": string,"p_from": string,"p_org": string,"p_to": string }; Returns: {
              "amount": number,"currency": string,"resource_id": string,"service_name": string
            }[]
                           },
"resource_daily_costs":
{ Args: { "p_from": string,"p_resource": string,"p_to": string }; Returns: {
              "amount": number,"currency": string,"usage_date": string
            }[]
                           },
"revoke_connection_access":
{ Args: { "p_connection_id": string }; Returns: undefined
                           },
"revoke_my_session":
{ Args: { "p_session_id": string }; Returns: boolean
                           },
"rotate_connection_credential":
{ Args: { "p_auth_tag": string,"p_ciphertext": string,"p_connection_id": string,"p_expected_revision": number,"p_iv": string,"p_key_version": number }; Returns: boolean
                           },
"run_maintenance_turn":
{ Args: { "p_limit"?: number,"p_subject": string,"p_task": string }; Returns: Json
                           },
"schedule_pending_sync_follow_ups":
{ Args: { "p_limit"?: number }; Returns: number
                           },
"schedule_pending_sync_follow_ups_scoped":
{ Args: { "p_connection_id": string,"p_limit"?: number }; Returns: number
                           },
"schedule_sync_follow_up":
{ Args: { "p_job_id": string }; Returns: number
                           },
"seed_demo_workspace":
{ Args: { "p_org": string,"p_owner": string,"p_seed": Json }; Returns: undefined
                           },
"start_consent_connection":
{ Args: { "p_application_id": string,"p_client": string,"p_display_name": string }; Returns: string
                           },
"sync_commit_cost_forecast":
{ Args: { "p_job_id": string,"p_now": string,"p_subscription_id": string }; Returns: number
                           },
"sync_commit_costs":
{ Args: { "p_from": string,"p_history_from": string,"p_job_id": string,"p_now": string,"p_subscription_id": string,"p_to": string }; Returns: number
                           },
"sync_commit_directory":
{ Args: { "p_expected": number,"p_job_id": string,"p_now": string,"p_object_type": string }; Returns: Json
                           },
"sync_commit_directory_links":
{ Args: { "p_expected": number,"p_incomplete"?: string,"p_job_id": string,"p_now": string,"p_relation": string }; Returns: Json
                           },
"sync_commit_inventory":
{ Args: { "p_deleted": (string)[],"p_job_id": string,"p_missing": (string)[],"p_now": string }; Returns: {
              "changes": number,"deleted": number,"missing": number,"resources": number
            }[]
                           },
"sync_commit_monitor_alerts":
{ Args: { "p_complete": boolean,"p_job_id": string,"p_now": string,"p_subscription_ids": (string)[] }; Returns: Json
                           },
"sync_commit_provider_records":
{ Args: { "p_complete": boolean,"p_job_id": string,"p_now": string,"p_source": string,"p_subscription_ids": (string)[] }; Returns: Json
                           },
"sync_notify_credentials":
{ Args: { "p_job_id": string }; Returns: number
                           },
"sync_quota_waits":
{ Args: { "p_job_id": string }; Returns: Json
                           },
"sync_record_quota_wait":
{ Args: { "p_job_id": string,"p_scope": string,"p_until": string }; Returns: undefined
                           },
"sync_retry_superseded":
{ Args: { "p_job_id": string }; Returns: boolean
                           },
"sync_stage_reset":
{ Args: { "p_job_id": string }; Returns: undefined
                           },
"sync_stage_rows":
{ Args: { "p_job_id": string,"p_kind": string,"p_rows": Json }; Returns: number
                           },
"terms_status":
{ Args: Record<PropertyKey, never>; Returns: {
              "accepted": boolean,"current_version": string
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            
          }
        }
} as const

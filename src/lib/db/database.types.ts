
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "approval_decisions": {
                  Row: {
                    "created_at": string,"decided_by": string | null,"decision": string,"extraction_id": string | null,"id": string,"invoice_id": string,"org_id": string,"reason": string | null,"self_approved": boolean,"task_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"decided_by"?: string | null,"decision": string,"extraction_id"?: string | null,"id"?: string,"invoice_id": string,"org_id": string,"reason"?: string | null,"self_approved"?: boolean,"task_id": string
                  }
                  Update: {
                    "created_at"?: string,"decided_by"?: string | null,"decision"?: string,"extraction_id"?: string | null,"id"?: string,"invoice_id"?: string,"org_id"?: string,"reason"?: string | null,"self_approved"?: boolean,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "approval_decisions_extraction_id_invoice_id_fkey"
      columns: ["extraction_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoice_extractions"
      referencedColumns: ["id","invoice_id"]
    },{
      foreignKeyName: "approval_decisions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "approval_decisions_task_id_invoice_id_org_id_fkey"
      columns: ["task_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_tasks"
      referencedColumns: ["id","invoice_id","org_id"]
    }
                  ]
                },"approval_runs": {
                  Row: {
                    "auto_approve_daily_max_minor": number,"auto_approve_enabled": boolean,"auto_approve_max_minor": number,"created_at": string,"currency": string,"finished_at": string | null,"id": string,"invoice_id": string,"min_confidence": number,"n": number,"org_id": string,"outcome": string | null,"reason": string | null,"reopen_reason": string | null,"reopened": boolean,"rules_decided_at": string | null,"rules_decision": string | null,"rules_extraction_id": string | null,"rules_reasons": (string)[] | null,"rules_version": string | null,"sla_hours": number,"started_at": string | null,"status": Database["public"]['Enums']["approval_run_status"],"workflow_id": string,"note_failed_readings": undefined | null
                  }
                  ComputedFields: "note_failed_readings"
                  Insert: {
                    "auto_approve_daily_max_minor"?: number,"auto_approve_enabled": boolean,"auto_approve_max_minor": number,"created_at"?: string,"currency": string,"finished_at"?: string | null,"id"?: string,"invoice_id": string,"min_confidence": number,"n": number,"org_id": string,"outcome"?: string | null,"reason"?: string | null,"reopen_reason"?: string | null,"reopened"?: boolean,"rules_decided_at"?: string | null,"rules_decision"?: string | null,"rules_extraction_id"?: string | null,"rules_reasons"?: (string)[] | null,"rules_version"?: string | null,"sla_hours": number,"started_at"?: string | null,"status"?: Database["public"]['Enums']["approval_run_status"],"workflow_id"?: never
                  }
                  Update: {
                    "auto_approve_daily_max_minor"?: number,"auto_approve_enabled"?: boolean,"auto_approve_max_minor"?: number,"created_at"?: string,"currency"?: string,"finished_at"?: string | null,"id"?: string,"invoice_id"?: string,"min_confidence"?: number,"n"?: number,"org_id"?: string,"outcome"?: string | null,"reason"?: string | null,"reopen_reason"?: string | null,"reopened"?: boolean,"rules_decided_at"?: string | null,"rules_decision"?: string | null,"rules_extraction_id"?: string | null,"rules_reasons"?: (string)[] | null,"rules_version"?: string | null,"sla_hours"?: number,"started_at"?: string | null,"status"?: Database["public"]['Enums']["approval_run_status"],"workflow_id"?: never
                  }
                  Relationships: [
                    {
      foreignKeyName: "approval_runs_invoice_id_org_id_fkey"
      columns: ["invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["id","org_id"]
    },{
      foreignKeyName: "approval_runs_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "approval_runs_rules_extraction_fkey"
      columns: ["rules_extraction_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoice_extractions"
      referencedColumns: ["id","invoice_id"]
    }
                  ]
                },"approval_settings": {
                  Row: {
                    "auto_approve_daily_max_minor": number,"auto_approve_enabled": boolean,"auto_approve_max_minor": number,"currency": string,"min_confidence": number,"org_id": string,"sla_hours": number,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "auto_approve_daily_max_minor"?: number,"auto_approve_enabled"?: boolean,"auto_approve_max_minor"?: number,"currency"?: string,"min_confidence"?: number,"org_id": string,"sla_hours"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "auto_approve_daily_max_minor"?: number,"auto_approve_enabled"?: boolean,"auto_approve_max_minor"?: number,"currency"?: string,"min_confidence"?: number,"org_id"?: string,"sla_hours"?: number,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "approval_settings_org_id_fkey"
      columns: ["org_id"]
isOneToOne: true
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"approval_tasks": {
                  Row: {
                    "created_at": string,"due_at": string,"escalated_at": string | null,"expires_at": string,"extraction_id": string | null,"id": string,"invoice_id": string,"org_id": string,"run_id": string,"status": Database["public"]['Enums']["approval_task_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"due_at": string,"escalated_at"?: string | null,"expires_at": string,"extraction_id"?: string | null,"id"?: string,"invoice_id": string,"org_id": string,"run_id": string,"status"?: Database["public"]['Enums']["approval_task_status"]
                  }
                  Update: {
                    "created_at"?: string,"due_at"?: string,"escalated_at"?: string | null,"expires_at"?: string,"extraction_id"?: string | null,"id"?: string,"invoice_id"?: string,"org_id"?: string,"run_id"?: string,"status"?: Database["public"]['Enums']["approval_task_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "approval_tasks_extraction_id_invoice_id_fkey"
      columns: ["extraction_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoice_extractions"
      referencedColumns: ["id","invoice_id"]
    },{
      foreignKeyName: "approval_tasks_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "approval_tasks_run_id_invoice_id_org_id_fkey"
      columns: ["run_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_runs"
      referencedColumns: ["id","invoice_id","org_id"]
    }
                  ]
                },"audit_log": {
                  Row: {
                    "actor_id": string | null,"actor_type": string,"created_at": string,"detail": NonNullable<Json>,"event": string,"id": number,"invoice_id": string,"org_id": string,"run_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"actor_type": string,"created_at"?: string,"detail"?: NonNullable<Json>,"event": string,"id"?: never,"invoice_id": string,"org_id": string,"run_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"actor_type"?: string,"created_at"?: string,"detail"?: NonNullable<Json>,"event"?: string,"id"?: never,"invoice_id"?: string,"org_id"?: string,"run_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_log_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "audit_log_run_id_invoice_id_org_id_fkey"
      columns: ["run_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_runs"
      referencedColumns: ["id","invoice_id","org_id"]
    }
                  ]
                },"invitations": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"email": string,"expires_at": string,"id": string,"invited_by": string | null,"org_id": string,"revoked_at": string | null,"role": Database["public"]['Enums']["org_role"],"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email": string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"org_id": string,"revoked_at"?: string | null,"role": Database["public"]['Enums']["org_role"],"token_hash": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"email"?: string,"expires_at"?: string,"id"?: string,"invited_by"?: string | null,"org_id"?: string,"revoked_at"?: string | null,"role"?: Database["public"]['Enums']["org_role"],"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invitations_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"invoice_extractions": {
                  Row: {
                    "approval_run_id": string | null,"attempt": string | null,"confidence": Json | null,"corrected_from": string | null,"currency": string | null,"due_date": string | null,"duration_ms": number | null,"error_code": string | null,"error_detail": string | null,"finished_at": string | null,"id": string,"input_tokens": number | null,"invoice_date": string | null,"invoice_id": string,"invoice_number": string | null,"model": string | null,"org_id": string,"output_tokens": number | null,"overall_confidence": number | null,"problems": (string)[] | null,"prompt_version": string | null,"provider": string | null,"recorded_by": string,"requested_by": string | null,"started_at": string,"status": Database["public"]['Enums']["extraction_status"],"tax_minor": number | null,"total_minor": number | null,"used_vision": boolean | null,"vendor_name": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "approval_run_id"?: string | null,"attempt"?: string | null,"confidence"?: Json | null,"corrected_from"?: string | null,"currency"?: string | null,"due_date"?: string | null,"duration_ms"?: number | null,"error_code"?: string | null,"error_detail"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"invoice_date"?: string | null,"invoice_id": string,"invoice_number"?: string | null,"model"?: string | null,"org_id": string,"output_tokens"?: number | null,"overall_confidence"?: number | null,"problems"?: (string)[] | null,"prompt_version"?: string | null,"provider"?: string | null,"recorded_by"?: string,"requested_by"?: string | null,"started_at"?: string,"status"?: Database["public"]['Enums']["extraction_status"],"tax_minor"?: number | null,"total_minor"?: number | null,"used_vision"?: boolean | null,"vendor_name"?: string | null
                  }
                  Update: {
                    "approval_run_id"?: string | null,"attempt"?: string | null,"confidence"?: Json | null,"corrected_from"?: string | null,"currency"?: string | null,"due_date"?: string | null,"duration_ms"?: number | null,"error_code"?: string | null,"error_detail"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"invoice_date"?: string | null,"invoice_id"?: string,"invoice_number"?: string | null,"model"?: string | null,"org_id"?: string,"output_tokens"?: number | null,"overall_confidence"?: number | null,"problems"?: (string)[] | null,"prompt_version"?: string | null,"provider"?: string | null,"recorded_by"?: string,"requested_by"?: string | null,"started_at"?: string,"status"?: Database["public"]['Enums']["extraction_status"],"tax_minor"?: number | null,"total_minor"?: number | null,"used_vision"?: boolean | null,"vendor_name"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_extractions_approval_run_fkey"
      columns: ["approval_run_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_runs"
      referencedColumns: ["id","invoice_id","org_id"]
    },{
      foreignKeyName: "invoice_extractions_corrected_from_fkey"
      columns: ["corrected_from","invoice_id"]
isOneToOne: false
      referencedRelation: "invoice_extractions"
      referencedColumns: ["id","invoice_id"]
    },{
      foreignKeyName: "invoice_extractions_invoice_id_fkey"
      columns: ["invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invoice_extractions_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"invoices": {
                  Row: {
                    "content_sha256": string,"content_type": string,"created_at": string,"file_name": string,"id": string,"org_id": string,"size_bytes": number,"status": Database["public"]['Enums']["invoice_status"],"uploaded_at": string | null,"uploaded_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "content_sha256": string,"content_type": string,"created_at"?: string,"file_name": string,"id"?: string,"org_id": string,"size_bytes": number,"status"?: Database["public"]['Enums']["invoice_status"],"uploaded_at"?: string | null,"uploaded_by"?: string | null
                  }
                  Update: {
                    "content_sha256"?: string,"content_type"?: string,"created_at"?: string,"file_name"?: string,"id"?: string,"org_id"?: string,"size_bytes"?: number,"status"?: Database["public"]['Enums']["invoice_status"],"uploaded_at"?: string | null,"uploaded_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoices_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"ledger_entries": {
                  Row: {
                    "amount_minor": number,"created_at": string,"currency": string,"id": string,"idempotency_key": string,"invoice_id": string,"kind": string,"org_id": string,"run_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_minor": number,"created_at"?: string,"currency": string,"id"?: string,"idempotency_key": string,"invoice_id": string,"kind": string,"org_id": string,"run_id": string
                  }
                  Update: {
                    "amount_minor"?: number,"created_at"?: string,"currency"?: string,"id"?: string,"idempotency_key"?: string,"invoice_id"?: string,"kind"?: string,"org_id"?: string,"run_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ledger_entries_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "ledger_entries_run_id_invoice_id_org_id_fkey"
      columns: ["run_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_runs"
      referencedColumns: ["id","invoice_id","org_id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "created_at": string,"org_id": string,"role": Database["public"]['Enums']["org_role"],"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"org_id": string,"role": Database["public"]['Enums']["org_role"],"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"org_id"?: string,"role"?: Database["public"]['Enums']["org_role"],"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"org_events": {
                  Row: {
                    "action": string,"actor_id": string | null,"created_at": string,"detail": NonNullable<Json>,"id": number,"org_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"created_at"?: string,"detail"?: NonNullable<Json>,"id"?: never,"org_id": string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"created_at"?: string,"detail"?: NonNullable<Json>,"id"?: never,"org_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "org_events_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"slug": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"slug": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"slug"?: string
                  }
                  Relationships: [
                    
                  ]
                },"reminder_emails": {
                  Row: {
                    "attempts": number,"available_at": string,"created_at": string,"finished_at": string | null,"id": string,"org_id": string,"outcome": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"available_at"?: string,"created_at"?: string,"finished_at"?: string | null,"id"?: string,"org_id": string,"outcome"?: string | null,"user_id": string
                  }
                  Update: {
                    "attempts"?: number,"available_at"?: string,"created_at"?: string,"finished_at"?: string | null,"id"?: string,"org_id"?: string,"outcome"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminder_emails_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"reminder_tasks": {
                  Row: {
                    "email_id": string,"kind": string,"org_id": string,"task_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "email_id": string,"kind": string,"org_id": string,"task_id": string,"user_id": string
                  }
                  Update: {
                    "email_id"?: string,"kind"?: string,"org_id"?: string,"task_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminder_tasks_email_id_org_id_user_id_fkey"
      columns: ["email_id","org_id","user_id"]
isOneToOne: false
      referencedRelation: "reminder_emails"
      referencedColumns: ["id","org_id","user_id"]
    },{
      foreignKeyName: "reminder_tasks_task_id_fkey"
      columns: ["task_id"]
isOneToOne: false
      referencedRelation: "approval_tasks"
      referencedColumns: ["id"]
    }
                  ]
                },"workflow_outbox": {
                  Row: {
                    "attempts": number,"available_at": string,"created_at": string,"dedupe_key": string,"delivered_at": string | null,"first_claimed_at": string | null,"id": string,"invoice_id": string,"kind": string,"last_error_code": string | null,"org_id": string,"payload": NonNullable<Json>,"run_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"available_at"?: string,"created_at"?: string,"dedupe_key": string,"delivered_at"?: string | null,"first_claimed_at"?: string | null,"id"?: string,"invoice_id": string,"kind": string,"last_error_code"?: string | null,"org_id": string,"payload": NonNullable<Json>,"run_id": string
                  }
                  Update: {
                    "attempts"?: number,"available_at"?: string,"created_at"?: string,"dedupe_key"?: string,"delivered_at"?: string | null,"first_claimed_at"?: string | null,"id"?: string,"invoice_id"?: string,"kind"?: string,"last_error_code"?: string | null,"org_id"?: string,"payload"?: NonNullable<Json>,"run_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "workflow_outbox_org_id_fkey"
      columns: ["org_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "workflow_outbox_run_id_invoice_id_org_id_fkey"
      columns: ["run_id","invoice_id","org_id"]
isOneToOne: false
      referencedRelation: "approval_runs"
      referencedColumns: ["id","invoice_id","org_id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "abort_invoice_upload":
{ Args: { "invoice": string }; Returns: undefined
                           },
"accept_invitation":
{ Args: { "invitation_token": string }; Returns: {
              "created_at": string,
"org_id": string,
"role": Database["public"]['Enums']["org_role"],
"user_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "memberships"
        isOneToOne: true
        isSetofReturn: false
      } },
"add_audit_entry":
{ Args: { "actor": string,"facts"?: Json,"run": Omit<Database["public"]['Tables']["approval_runs"]['Row'], Database["public"]['Tables']["approval_runs"]['ComputedFields']>,"what": string,"who"?: string }; Returns: undefined
                           },
"can_delete_invoice_object":
{ Args: { "object_name": string }; Returns: boolean
                           },
"can_read_invoice_object":
{ Args: { "object_name": string }; Returns: boolean
                           },
"can_upload_invoice_object":
{ Args: { "object_name": string }; Returns: boolean
                           },
"clean_extraction_detail":
{ Args: { "detail": string }; Returns: string
                           },
"clean_reason":
{ Args: { "reason": string }; Returns: string
                           },
"cleanup_candidates":
{ Args: { "older_than": string }; Returns: {
              "invoice_id": string,"kind": string,"object_name": string,"org_id": string
            }[]
                           },
"cleanup_release_upload":
{ Args: { "invoice": string,"older_than": string }; Returns: boolean
                           },
"correct_invoice_values":
{ Args: { "extraction": string,"new_currency": string,"new_due_date": string,"new_invoice_date": string,"new_invoice_number": string,"new_tax_minor": number,"new_total_minor": number,"new_vendor_name": string,"task": string }; Returns: string
                           },
"counted_readings":
{ Args: { "invoice": string }; Returns: number
                           },
"create_invitation":
{ Args: { "hash": string,"invite_email": string,"invite_role": Database["public"]['Enums']["org_role"],"org": string }; Returns: {
              "inv_email": string,"inv_expires_at": string,"inv_id": string,"inv_role": Database["public"]['Enums']["org_role"]
            }[]
                           },
"create_invoice":
{ Args: { "invoice_content_type": string,"invoice_file_name": string,"invoice_sha256": string,"invoice_size_bytes": number,"org": string }; Returns: {
              "invoice_id": string,"storage_path": string
            }[]
                           },
"create_organization":
{ Args: { "org_name": string }; Returns: {
              "created_at": string,
"created_by": string | null,
"id": string,
"name": string,
"slug": string
            }
                          SetofOptions: {
        from: "*"
        to: "organizations"
        isOneToOne: true
        isSetofReturn: false
      } },
"decide_approval":
{ Args: { "decision": string,"extraction": string,"reason": string,"task": string }; Returns: string
                           },
"delete_invoice":
{ Args: { "invoice": string }; Returns: undefined
                           },
"enqueue_approval_run":
{ Args: { "invoice": string,"reopen"?: boolean }; Returns: string
                           },
"fail_extraction":
{ Args: { "code": string,"detail": string,"run": string }; Returns: undefined
                           },
"finish_invoice_upload":
{ Args: { "invoice": string }; Returns: undefined
                           },
"get_approval_settings":
{ Args: { "org": string }; Returns: {
              "auto_approve_daily_max_minor": number,"auto_approve_enabled": boolean,"auto_approve_max_minor": number,"currency": string,"min_confidence": number,"sla_hours": number,"updated_at": string
            }[]
                           },
"get_invoice":
{ Args: { "invoice": string }; Returns: {
              "content_sha256": string,"content_type": string,"file_name": string,"invoice_id": string,"org_id": string,"size_bytes": number,"status": Database["public"]['Enums']["invoice_status"],"uploaded_at": string,"uploader_email": string
            }[]
                           },
"has_org_role":
{ Args: { "org": string,"roles": (Database["public"]['Enums']["org_role"])[] }; Returns: boolean
                           },
"invoice_path_invoice":
{ Args: { "object_name": string }; Returns: string
                           },
"invoice_path_org":
{ Args: { "object_name": string }; Returns: string
                           },
"is_correction":
{ Args: { "extraction": string }; Returns: boolean
                           },
"is_org_member":
{ Args: { "org": string }; Returns: boolean
                           },
"list_approval_tasks":
{ Args: { "org": string,"page_number"?: number }; Returns: {
              "can_approve": boolean,"created_at": string,"currency": string,"due_at": string,"escalated_at": string,"expires_at": string,"extraction_id": string,"file_name": string,"invoice_id": string,"task_id": string,"total_count": number,"total_minor": number,"uploader_email": string,"vendor_name": string
            }[]
                           },
"list_extractions":
{ Args: { "invoice": string }; Returns: {
              "approval_run_id": string | null,
"attempt": string | null,
"confidence": Json | null,
"corrected_from": string | null,
"currency": string | null,
"due_date": string | null,
"duration_ms": number | null,
"error_code": string | null,
"error_detail": string | null,
"finished_at": string | null,
"id": string,
"input_tokens": number | null,
"invoice_date": string | null,
"invoice_id": string,
"invoice_number": string | null,
"model": string | null,
"org_id": string,
"output_tokens": number | null,
"overall_confidence": number | null,
"problems": (string)[] | null,
"prompt_version": string | null,
"provider": string | null,
"recorded_by": string,
"requested_by": string | null,
"started_at": string,
"status": Database["public"]['Enums']["extraction_status"],
"tax_minor": number | null,
"total_minor": number | null,
"used_vision": boolean | null,
"vendor_name": string | null
            }[]
                          SetofOptions: {
        from: "*"
        to: "invoice_extractions"
        isOneToOne: false
        isSetofReturn: true
      } },
"list_invoices":
{ Args: { "org": string,"page_number"?: number }; Returns: {
              "content_type": string,"file_name": string,"invoice_id": string,"size_bytes": number,"status": Database["public"]['Enums']["invoice_status"],"total_count": number,"uploaded_at": string,"uploader_email": string
            }[]
                           },
"list_members":
{ Args: { "org": string }; Returns: {
              "joined_at": string,"member_email": string,"member_id": string,"member_role": Database["public"]['Enums']["org_role"]
            }[]
                           },
"list_timeline":
{ Args: { "invoice": string }; Returns: {
              "actor_email": string,"actor_type": string,"created_at": string,"detail": Json,"entry_id": number,"event": string,"note": string,"run_number": number
            }[]
                           },
"lock_approval_run":
{ Args: { "invoice": string,"run": string }; Returns: {
              "auto_approve_daily_max_minor": number,
"auto_approve_enabled": boolean,
"auto_approve_max_minor": number,
"created_at": string,
"currency": string,
"finished_at": string | null,
"id": string,
"invoice_id": string,
"min_confidence": number,
"n": number,
"org_id": string,
"outcome": string | null,
"reason": string | null,
"reopen_reason": string | null,
"reopened": boolean,
"rules_decided_at": string | null,
"rules_decision": string | null,
"rules_extraction_id": string | null,
"rules_reasons": (string)[] | null,
"rules_version": string | null,
"sla_hours": number,
"started_at": string | null,
"status": Database["public"]['Enums']["approval_run_status"],
"workflow_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "approval_runs"
        isOneToOne: true
        isSetofReturn: false
      } },
"newest_result":
{ Args: { "invoice": string }; Returns: string
                           },
"note_failed_readings":
{ Args: { "run": Omit<Database["public"]['Tables']["approval_runs"]['Row'], Database["public"]['Tables']["approval_runs"]['ComputedFields']> }; Returns: undefined
                           },
"org_role_of":
{ Args: { "org": string }; Returns: Database["public"]['Enums']["org_role"]
                           },
"readings_today":
{ Args: { "org": string }; Returns: number
                           },
"record_extraction":
{ Args: { "extracted_currency": string,"extracted_due_date": string,"extracted_invoice_date": string,"extracted_invoice_number": string,"extracted_tax_minor": number,"extracted_total_minor": number,"extracted_vendor_name": string,"field_confidence": Json,"result_confidence": number,"result_problems": (string)[],"run": string,"tokens_in": number,"tokens_out": number,"took_ms": number,"used_model": string,"used_prompt_version": string,"used_provider": string,"vision": boolean }; Returns: undefined
                           },
"reminder_candidates":
{ Args: Record<PropertyKey, never>; Returns: {
              "due_at": string,"kind": string,"org_id": string,"task_id": string,"user_id": string
            }[]
                           },
"reopen_invoice":
{ Args: { "invoice": string,"reason"?: string }; Returns: string
                           },
"request_reextraction":
{ Args: { "invoice": string }; Returns: boolean
                           },
"reserved_org_slugs":
{ Args: Record<PropertyKey, never>; Returns: (string)[]
                           },
"start_extraction":
{ Args: { "invoice": string }; Returns: {
              "content_sha256": string,"content_type": string,"org_id": string,"run_id": string,"size_bytes": number,"storage_path": string
            }[]
                           },
"update_approval_settings":
{ Args: { "new_auto_approve_daily_max_minor"?: number,"new_auto_approve_enabled": boolean,"new_auto_approve_max_minor": number,"new_currency": string,"new_min_confidence": number,"new_sla_hours": number,"org": string }; Returns: undefined
                           },
"valid_audit_detail":
{ Args: { "detail": Json }; Returns: boolean
                           },
"valid_extraction_confidence":
{ Args: { "conf": Json }; Returns: boolean
                           },
"valid_extraction_problems":
{ Args: { "problems": (string)[] }; Returns: boolean
                           },
"wf_active_runs":
{ Args: { "after_run"?: string,"batch"?: number }; Returns: {
              "invoice_id": string,"org_id": string,"run_id": string,"workflow_id": string
            }[]
                           },
"wf_claim_outbox":
{ Args: { "batch"?: number }; Returns: {
              "attempts": number,"decision_id": string,"invoice_id": string,"kind": string,"org_id": string,"outbox_id": string,"run_id": string,"workflow_id": string
            }[]
                           },
"wf_claim_reminders":
{ Args: { "batch"?: number,"daily_cap"?: number }; Returns: {
              "email_id": string,"organization_name": string,"organization_slug": string,"overdue": number,"recipient": string,"waiting": number
            }[]
                           },
"wf_create_task":
{ Args: { "invoice": string,"run": string,"sla"?: number }; Returns: {
              "due_at": string,"due_soon_at": string,"expires_at": string,"task_id": string
            }[]
                           },
"wf_escalate":
{ Args: { "invoice": string,"run": string }; Returns: Database["public"]['Enums']["approval_task_status"]
                           },
"wf_evaluate_rules":
{ Args: { "invoice": string,"run": string }; Returns: {
              "decision": string,"reasons": (string)[]
            }[]
                           },
"wf_expire":
{ Args: { "invoice": string,"run": string }; Returns: Database["public"]['Enums']["approval_task_status"]
                           },
"wf_fail_extraction":
{ Args: { "code": string,"detail"?: string,"extraction": string,"invoice": string,"run": string }; Returns: undefined
                           },
"wf_finalize":
{ Args: { "ending": string,"invoice": string,"run": string,"why"?: string }; Returns: string
                           },
"wf_ledger":
{ Args: { "entry_kind": string,"invoice": string,"run": string }; Returns: string
                           },
"wf_mark_delivered":
{ Args: { "error"?: string,"outbox": string }; Returns: undefined
                           },
"wf_mark_reminder":
{ Args: { "email": string,"result": string }; Returns: undefined
                           },
"wf_note":
{ Args: { "code"?: string,"invoice": string,"run": string,"what": string }; Returns: undefined
                           },
"wf_record_extraction":
{ Args: { "extracted_currency": string,"extracted_due_date": string,"extracted_invoice_date": string,"extracted_invoice_number": string,"extracted_tax_minor": number,"extracted_total_minor": number,"extracted_vendor_name": string,"extraction": string,"field_confidence": Json,"invoice": string,"result_confidence": number,"result_problems": (string)[],"run": string,"tokens_in": number,"tokens_out": number,"took_ms": number,"used_model": string,"used_prompt_version": string,"used_provider": string,"vision": boolean }; Returns: undefined
                           },
"wf_run_state":
{ Args: { "invoice": string,"run": string }; Returns: {
              "decision": string,"decision_id": string,"due_at": string,"expires_at": string,"outcome": string,"rules_decision": string,"run_status": Database["public"]['Enums']["approval_run_status"],"task_id": string,"task_status": Database["public"]['Enums']["approval_task_status"]
            }[]
                           },
"wf_start_extraction":
{ Args: { "invoice": string,"run": string,"step": string }; Returns: {
              "content_sha256": string,"content_type": string,"extraction_id": string,"extraction_status": Database["public"]['Enums']["extraction_status"],"org_id": string,"size_bytes": number,"storage_path": string
            }[]
                           },
"wf_start_run":
{ Args: { "invoice": string,"run": string }; Returns: {
              "run_status": Database["public"]['Enums']["approval_run_status"],"sla_seconds": number
            }[]
                           },
"write_ledger_entry":
{ Args: { "amount": number,"cur": string,"entry_kind": string,"run": Omit<Database["public"]['Tables']["approval_runs"]['Row'], Database["public"]['Tables']["approval_runs"]['ComputedFields']> }; Returns: string
                           }
          }
          Enums: {
            "approval_run_status": "pending_start"|"running"|"awaiting_human"|"completed"|"needs_attention","approval_task_status": "pending"|"approved"|"rejected"|"expired","extraction_status": "running"|"succeeded"|"needs_review"|"failed","invoice_status": "uploading"|"uploaded"|"processing"|"awaiting_approval"|"approved"|"rejected"|"needs_attention","org_role": "owner"|"admin"|"approver"|"member"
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
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            "approval_run_status": ["pending_start", "running", "awaiting_human", "completed", "needs_attention"],"approval_task_status": ["pending", "approved", "rejected", "expired"],"extraction_status": ["running", "succeeded", "needs_review", "failed"],"invoice_status": ["uploading", "uploaded", "processing", "awaiting_approval", "approved", "rejected", "needs_attention"],"org_role": ["owner", "admin", "approver", "member"]
          }
        }
} as const

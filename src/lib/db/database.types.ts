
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
            "invitations": {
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
                    "confidence": Json | null,"currency": string | null,"due_date": string | null,"duration_ms": number | null,"error_code": string | null,"error_detail": string | null,"finished_at": string | null,"id": string,"input_tokens": number | null,"invoice_date": string | null,"invoice_id": string,"invoice_number": string | null,"model": string | null,"org_id": string,"output_tokens": number | null,"overall_confidence": number | null,"problems": (string)[] | null,"prompt_version": string | null,"provider": string | null,"requested_by": string | null,"started_at": string,"status": Database["public"]['Enums']["extraction_status"],"tax_minor": number | null,"total_minor": number | null,"used_vision": boolean | null,"vendor_name": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "confidence"?: Json | null,"currency"?: string | null,"due_date"?: string | null,"duration_ms"?: number | null,"error_code"?: string | null,"error_detail"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"invoice_date"?: string | null,"invoice_id": string,"invoice_number"?: string | null,"model"?: string | null,"org_id": string,"output_tokens"?: number | null,"overall_confidence"?: number | null,"problems"?: (string)[] | null,"prompt_version"?: string | null,"provider"?: string | null,"requested_by"?: string | null,"started_at"?: string,"status"?: Database["public"]['Enums']["extraction_status"],"tax_minor"?: number | null,"total_minor"?: number | null,"used_vision"?: boolean | null,"vendor_name"?: string | null
                  }
                  Update: {
                    "confidence"?: Json | null,"currency"?: string | null,"due_date"?: string | null,"duration_ms"?: number | null,"error_code"?: string | null,"error_detail"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number | null,"invoice_date"?: string | null,"invoice_id"?: string,"invoice_number"?: string | null,"model"?: string | null,"org_id"?: string,"output_tokens"?: number | null,"overall_confidence"?: number | null,"problems"?: (string)[] | null,"prompt_version"?: string | null,"provider"?: string | null,"requested_by"?: string | null,"started_at"?: string,"status"?: Database["public"]['Enums']["extraction_status"],"tax_minor"?: number | null,"total_minor"?: number | null,"used_vision"?: boolean | null,"vendor_name"?: string | null
                  }
                  Relationships: [
                    {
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
"cleanup_candidates":
{ Args: { "older_than": string }; Returns: {
              "invoice_id": string,"kind": string,"object_name": string,"org_id": string
            }[]
                           },
"cleanup_release_upload":
{ Args: { "invoice": string,"older_than": string }; Returns: boolean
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
"delete_invoice":
{ Args: { "invoice": string }; Returns: undefined
                           },
"fail_extraction":
{ Args: { "code": string,"detail": string,"run": string }; Returns: undefined
                           },
"finish_invoice_upload":
{ Args: { "invoice": string }; Returns: undefined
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
"is_org_member":
{ Args: { "org": string }; Returns: boolean
                           },
"list_extractions":
{ Args: { "invoice": string }; Returns: {
              "confidence": Json | null,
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
"org_role_of":
{ Args: { "org": string }; Returns: Database["public"]['Enums']["org_role"]
                           },
"record_extraction":
{ Args: { "extracted_currency": string,"extracted_due_date": string,"extracted_invoice_date": string,"extracted_invoice_number": string,"extracted_tax_minor": number,"extracted_total_minor": number,"extracted_vendor_name": string,"field_confidence": Json,"result_confidence": number,"result_problems": (string)[],"run": string,"tokens_in": number,"tokens_out": number,"took_ms": number,"used_model": string,"used_prompt_version": string,"used_provider": string,"vision": boolean }; Returns: undefined
                           },
"reserved_org_slugs":
{ Args: Record<PropertyKey, never>; Returns: (string)[]
                           },
"start_extraction":
{ Args: { "invoice": string }; Returns: {
              "content_sha256": string,"content_type": string,"org_id": string,"run_id": string,"size_bytes": number,"storage_path": string
            }[]
                           },
"valid_extraction_confidence":
{ Args: { "conf": Json }; Returns: boolean
                           },
"valid_extraction_problems":
{ Args: { "problems": (string)[] }; Returns: boolean
                           }
          }
          Enums: {
            "extraction_status": "running"|"succeeded"|"needs_review"|"failed","invoice_status": "uploading"|"uploaded","org_role": "owner"|"admin"|"approver"|"member"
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
            "extraction_status": ["running", "succeeded", "needs_review", "failed"],"invoice_status": ["uploading", "uploaded"],"org_role": ["owner", "admin", "approver", "member"]
          }
        }
} as const

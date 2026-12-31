export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      ai_chat_messages: {
        Row: {
          content: string
          created_at: string
          id: string
          name: string | null
          role: string
          session_id: string
          tool_call_id: string | null
          tool_calls: Json | null
        }
        Insert: {
          content: string
          created_at?: string
          id?: string
          name?: string | null
          role: string
          session_id: string
          tool_call_id?: string | null
          tool_calls?: Json | null
        }
        Update: {
          content?: string
          created_at?: string
          id?: string
          name?: string | null
          role?: string
          session_id?: string
          tool_call_id?: string | null
          tool_calls?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_chat_messages_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "ai_chat_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_chat_sessions: {
        Row: {
          created_at: string
          id: string
          is_archived: boolean
          restaurant_id: string
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_archived?: boolean
          restaurant_id: string
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_archived?: boolean
          restaurant_id?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_chat_sessions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      amortization_schedules: {
        Row: {
          created_at: string
          credit_account_id: string
          debit_account_id: string
          id: string
          kind: string
          last_month: string | null
          loan_id: string | null
          months: number
          name: string
          notes: string | null
          restaurant_id: string
          start_month: string
          total_amount: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          credit_account_id: string
          debit_account_id: string
          id?: string
          kind: string
          last_month?: string | null
          loan_id?: string | null
          months: number
          name: string
          notes?: string | null
          restaurant_id: string
          start_month: string
          total_amount: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          credit_account_id?: string
          debit_account_id?: string
          id?: string
          kind?: string
          last_month?: string | null
          loan_id?: string | null
          months?: number
          name?: string
          notes?: string | null
          restaurant_id?: string
          start_month?: string
          total_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "amortization_schedules_credit_account_id_restaurant_id_fkey"
            columns: ["credit_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "amortization_schedules_debit_account_id_restaurant_id_fkey"
            columns: ["debit_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "amortization_schedules_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "amortization_schedules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      area_catalog: {
        Row: {
          area_key: string
          band: string
          max_level_collaborator: string | null
          sort_order: number
          ui_group: string
        }
        Insert: {
          area_key: string
          band: string
          max_level_collaborator?: string | null
          sort_order: number
          ui_group: string
        }
        Update: {
          area_key?: string
          band?: string
          max_level_collaborator?: string | null
          sort_order?: number
          ui_group?: string
        }
        Relationships: []
      }
      asset_depreciation_schedule: {
        Row: {
          accumulated_after: number
          asset_id: string
          depreciation_amount: number
          id: string
          journal_entry_id: string | null
          net_book_value: number
          period_end_date: string
          period_start_date: string
          posted_at: string
          posted_by: string | null
          restaurant_id: string
        }
        Insert: {
          accumulated_after: number
          asset_id: string
          depreciation_amount: number
          id?: string
          journal_entry_id?: string | null
          net_book_value: number
          period_end_date: string
          period_start_date: string
          posted_at?: string
          posted_by?: string | null
          restaurant_id: string
        }
        Update: {
          accumulated_after?: number
          asset_id?: string
          depreciation_amount?: number
          id?: string
          journal_entry_id?: string | null
          net_book_value?: number
          period_end_date?: string
          period_start_date?: string
          posted_at?: string
          posted_by?: string | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "asset_depreciation_schedule_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_depreciation_schedule_tenant_fkey"
            columns: ["asset_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      asset_photos: {
        Row: {
          asset_id: string
          caption: string | null
          created_at: string
          file_name: string
          file_size: number | null
          id: string
          is_primary: boolean
          mime_type: string | null
          restaurant_id: string
          storage_path: string
        }
        Insert: {
          asset_id: string
          caption?: string | null
          created_at?: string
          file_name: string
          file_size?: number | null
          id?: string
          is_primary?: boolean
          mime_type?: string | null
          restaurant_id: string
          storage_path: string
        }
        Update: {
          asset_id?: string
          caption?: string | null
          created_at?: string
          file_name?: string
          file_size?: number | null
          id?: string
          is_primary?: boolean
          mime_type?: string | null
          restaurant_id?: string
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "asset_photos_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_photos_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      asset_purchases: {
        Row: {
          account_id: string
          amount: number
          asset_id: string
          bank_transaction_id: string | null
          created_at: string
          disbursement_id: string | null
          id: string
          journal_entry_id: string | null
          restaurant_id: string
        }
        Insert: {
          account_id: string
          amount: number
          asset_id: string
          bank_transaction_id?: string | null
          created_at?: string
          disbursement_id?: string | null
          id?: string
          journal_entry_id?: string | null
          restaurant_id: string
        }
        Update: {
          account_id?: string
          amount?: number
          asset_id?: string
          bank_transaction_id?: string | null
          created_at?: string
          disbursement_id?: string | null
          id?: string
          journal_entry_id?: string | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "asset_purchases_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_disbursement_id_fkey"
            columns: ["disbursement_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_disbursement_id_fkey"
            columns: ["disbursement_id"]
            isOneToOne: false
            referencedRelation: "loan_disbursements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      assets: {
        Row: {
          accumulated_depreciation: number
          accumulated_depreciation_account_id: string | null
          asset_account_id: string | null
          category: string
          created_at: string
          depreciation_expense_account_id: string | null
          depreciation_from_month: string | null
          description: string | null
          disposal_date: string | null
          disposal_entry_id: string | null
          disposal_not_in_books: boolean
          disposal_notes: string | null
          disposal_proceeds: number | null
          id: string
          in_service_date: string | null
          last_depreciation_date: string | null
          location_id: string | null
          name: string
          notes: string | null
          purchase_cost: number
          purchase_date: string
          quantity: number
          restaurant_id: string
          salvage_value: number
          serial_number: string | null
          status: Database["public"]["Enums"]["asset_status_enum"]
          unit_cost: number
          updated_at: string
          useful_life_months: number
        }
        Insert: {
          accumulated_depreciation?: number
          accumulated_depreciation_account_id?: string | null
          asset_account_id?: string | null
          category: string
          created_at?: string
          depreciation_expense_account_id?: string | null
          depreciation_from_month?: string | null
          description?: string | null
          disposal_date?: string | null
          disposal_entry_id?: string | null
          disposal_not_in_books?: boolean
          disposal_notes?: string | null
          disposal_proceeds?: number | null
          id?: string
          in_service_date?: string | null
          last_depreciation_date?: string | null
          location_id?: string | null
          name: string
          notes?: string | null
          purchase_cost: number
          purchase_date: string
          quantity?: number
          restaurant_id: string
          salvage_value?: number
          serial_number?: string | null
          status?: Database["public"]["Enums"]["asset_status_enum"]
          unit_cost: number
          updated_at?: string
          useful_life_months: number
        }
        Update: {
          accumulated_depreciation?: number
          accumulated_depreciation_account_id?: string | null
          asset_account_id?: string | null
          category?: string
          created_at?: string
          depreciation_expense_account_id?: string | null
          depreciation_from_month?: string | null
          description?: string | null
          disposal_date?: string | null
          disposal_entry_id?: string | null
          disposal_not_in_books?: boolean
          disposal_notes?: string | null
          disposal_proceeds?: number | null
          id?: string
          in_service_date?: string | null
          last_depreciation_date?: string | null
          location_id?: string | null
          name?: string
          notes?: string | null
          purchase_cost?: number
          purchase_date?: string
          quantity?: number
          restaurant_id?: string
          salvage_value?: number
          serial_number?: string | null
          status?: Database["public"]["Enums"]["asset_status_enum"]
          unit_cost?: number
          updated_at?: string
          useful_life_months?: number
        }
        Relationships: [
          {
            foreignKeyName: "assets_accumulated_depreciation_account_id_fkey"
            columns: ["accumulated_depreciation_account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assets_asset_account_id_fkey"
            columns: ["asset_account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assets_depreciation_expense_account_id_fkey"
            columns: ["depreciation_expense_account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assets_disposal_entry_id_fkey"
            columns: ["disposal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "assets_disposal_entry_id_fkey"
            columns: ["disposal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "assets_disposal_entry_id_fkey"
            columns: ["disposal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "assets_disposal_entry_id_fkey"
            columns: ["disposal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assets_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "inventory_locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assets_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      auth_audit_log: {
        Row: {
          created_at: string | null
          employee_id: string | null
          event_type: string
          id: string
          metadata: Json | null
          restaurant_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string | null
          employee_id?: string | null
          event_type: string
          id?: string
          metadata?: Json | null
          restaurant_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          employee_id?: string | null
          event_type?: string
          id?: string
          metadata?: Json | null
          restaurant_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "auth_audit_log_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auth_audit_log_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auth_audit_log_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auth_audit_log_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auth_audit_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      auto_bank_transfer_runs: {
        Row: {
          last_run_at: string
          restaurant_id: string
          waiting_since: string | null
        }
        Insert: {
          last_run_at: string
          restaurant_id: string
          waiting_since?: string | null
        }
        Update: {
          last_run_at?: string
          restaurant_id?: string
          waiting_since?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "auto_bank_transfer_runs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      auto_bank_transfers: {
        Row: {
          amount: number
          created_at: string
          entry_day: string
          id: string
          inflow_id: string
          journal_entry_id: string | null
          mode: string
          outflow_id: string
          restaurant_id: string
        }
        Insert: {
          amount: number
          created_at?: string
          entry_day: string
          id?: string
          inflow_id: string
          journal_entry_id?: string | null
          mode: string
          outflow_id: string
          restaurant_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          entry_day?: string
          id?: string
          inflow_id?: string
          journal_entry_id?: string | null
          mode?: string
          outflow_id?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "auto_bank_transfers_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "auto_bank_transfers_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "auto_bank_transfers_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "auto_bank_transfers_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auto_bank_transfers_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      auto_deduction_settings: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "auto_deduction_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      availability_exceptions: {
        Row: {
          created_at: string | null
          date: string
          employee_id: string
          end_time: string | null
          id: string
          is_available: boolean
          reason: string | null
          restaurant_id: string
          start_time: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          date: string
          employee_id: string
          end_time?: string | null
          id?: string
          is_available?: boolean
          reason?: string | null
          restaurant_id: string
          start_time?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          date?: string
          employee_id?: string
          end_time?: string | null
          id?: string
          is_available?: boolean
          reason?: string | null
          restaurant_id?: string
          start_time?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "availability_exceptions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "availability_exceptions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "availability_exceptions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "availability_exceptions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "availability_exceptions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_account_balances: {
        Row: {
          account_mask: string | null
          account_name: string
          account_type: string | null
          as_of_date: string
          available_balance: number | null
          connected_bank_id: string
          created_at: string
          currency: string
          current_balance: number
          id: string
          is_active: boolean
          stripe_financial_account_id: string | null
          updated_at: string
        }
        Insert: {
          account_mask?: string | null
          account_name: string
          account_type?: string | null
          as_of_date?: string
          available_balance?: number | null
          connected_bank_id: string
          created_at?: string
          currency?: string
          current_balance?: number
          id?: string
          is_active?: boolean
          stripe_financial_account_id?: string | null
          updated_at?: string
        }
        Update: {
          account_mask?: string | null
          account_name?: string
          account_type?: string | null
          as_of_date?: string
          available_balance?: number | null
          connected_bank_id?: string
          created_at?: string
          currency?: string
          current_balance?: number
          id?: string
          is_active?: boolean
          stripe_financial_account_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_account_balances_connected_bank_id_fkey"
            columns: ["connected_bank_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_automation_settings: {
        Row: {
          record_clear_transfers: boolean
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          record_clear_transfers?: boolean
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          record_clear_transfers?: boolean
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_automation_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_feed_changes: {
        Row: {
          bank_transaction_id: string
          created_at: string
          detail: string | null
          dismissed_at: string | null
          dismissed_by: string | null
          new_amount: number
          new_status: Database["public"]["Enums"]["transaction_status_enum"]
          reason: string
          restaurant_id: string
          stripe_data: Json
          updated_at: string
        }
        Insert: {
          bank_transaction_id: string
          created_at?: string
          detail?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          new_amount: number
          new_status: Database["public"]["Enums"]["transaction_status_enum"]
          reason: string
          restaurant_id: string
          stripe_data: Json
          updated_at?: string
        }
        Update: {
          bank_transaction_id?: string
          created_at?: string
          detail?: string | null
          dismissed_at?: string | null
          dismissed_by?: string | null
          new_amount?: number
          new_status?: Database["public"]["Enums"]["transaction_status_enum"]
          reason?: string
          restaurant_id?: string
          stripe_data?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_feed_changes_bank_transaction_id_restaurant_id_fkey"
            columns: ["bank_transaction_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      bank_feed_start: {
        Row: {
          only_row: boolean
          started_at: string
        }
        Insert: {
          only_row?: boolean
          started_at?: string
        }
        Update: {
          only_row?: boolean
          started_at?: string
        }
        Relationships: []
      }
      bank_reauth_notices: {
        Row: {
          connected_bank_id: string
          deactivated_at: string
          id: string
          restaurant_id: string
          sent_at: string
          stage: string
        }
        Insert: {
          connected_bank_id: string
          deactivated_at: string
          id?: string
          restaurant_id: string
          sent_at?: string
          stage: string
        }
        Update: {
          connected_bank_id?: string
          deactivated_at?: string
          id?: string
          restaurant_id?: string
          sent_at?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_reauth_notices_bank_restaurant_fk"
            columns: ["connected_bank_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "bank_reauth_notices_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_reconciliation_lines: {
        Row: {
          amount: number
          bank_transaction_id: string | null
          description: string | null
          entry_date: string
          journal_entry_id: string
          journal_entry_line_id: string
          reconciliation_id: string
          reference_type: string | null
          source_key: string
          state: string
        }
        Insert: {
          amount: number
          bank_transaction_id?: string | null
          description?: string | null
          entry_date: string
          journal_entry_id: string
          journal_entry_line_id: string
          reconciliation_id: string
          reference_type?: string | null
          source_key: string
          state: string
        }
        Update: {
          amount?: number
          bank_transaction_id?: string | null
          description?: string | null
          entry_date?: string
          journal_entry_id?: string
          journal_entry_line_id?: string
          reconciliation_id?: string
          reference_type?: string | null
          source_key?: string
          state?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_reconciliation_lines_reconciliation_id_fkey"
            columns: ["reconciliation_id"]
            isOneToOne: false
            referencedRelation: "bank_reconciliations"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_reconciliations: {
        Row: {
          account_id: string
          cleared_total: number | null
          completed_at: string | null
          completed_by: string | null
          connected_bank_id: string | null
          created_at: string
          created_by: string | null
          end_balance: number
          fee_amount: number
          id: string
          interest_amount: number
          ledger_balance: number | null
          restaurant_id: string
          start_balance: number
          statement_date: string
          status: string
          uncleared_total: number | null
          undo_reason: string | null
          undone_at: string | null
          undone_by: string | null
        }
        Insert: {
          account_id: string
          cleared_total?: number | null
          completed_at?: string | null
          completed_by?: string | null
          connected_bank_id?: string | null
          created_at?: string
          created_by?: string | null
          end_balance: number
          fee_amount?: number
          id?: string
          interest_amount?: number
          ledger_balance?: number | null
          restaurant_id: string
          start_balance?: number
          statement_date: string
          status?: string
          uncleared_total?: number | null
          undo_reason?: string | null
          undone_at?: string | null
          undone_by?: string | null
        }
        Update: {
          account_id?: string
          cleared_total?: number | null
          completed_at?: string | null
          completed_by?: string | null
          connected_bank_id?: string | null
          created_at?: string
          created_by?: string | null
          end_balance?: number
          fee_amount?: number
          id?: string
          interest_amount?: number
          ledger_balance?: number | null
          restaurant_id?: string
          start_balance?: number
          statement_date?: string
          status?: string
          uncleared_total?: number | null
          undo_reason?: string | null
          undone_at?: string | null
          undone_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_reconciliations_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "bank_reconciliations_connected_bank_id_fkey"
            columns: ["connected_bank_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_reconciliations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_lines: {
        Row: {
          amount: number
          balance: number | null
          confidence_score: number | null
          created_at: string
          description: string
          duplicate_confidence: number | null
          duplicate_transaction_id: string | null
          has_validation_error: boolean | null
          id: string
          imported_transaction_id: string | null
          is_imported: boolean
          is_potential_duplicate: boolean | null
          line_sequence: number
          raw_data: Json | null
          source_account: string | null
          statement_upload_id: string
          transaction_date: string
          transaction_type: string | null
          updated_at: string
          user_excluded: boolean | null
          validation_errors: Json | null
          was_previously_deleted: boolean | null
        }
        Insert: {
          amount: number
          balance?: number | null
          confidence_score?: number | null
          created_at?: string
          description: string
          duplicate_confidence?: number | null
          duplicate_transaction_id?: string | null
          has_validation_error?: boolean | null
          id?: string
          imported_transaction_id?: string | null
          is_imported?: boolean
          is_potential_duplicate?: boolean | null
          line_sequence: number
          raw_data?: Json | null
          source_account?: string | null
          statement_upload_id: string
          transaction_date: string
          transaction_type?: string | null
          updated_at?: string
          user_excluded?: boolean | null
          validation_errors?: Json | null
          was_previously_deleted?: boolean | null
        }
        Update: {
          amount?: number
          balance?: number | null
          confidence_score?: number | null
          created_at?: string
          description?: string
          duplicate_confidence?: number | null
          duplicate_transaction_id?: string | null
          has_validation_error?: boolean | null
          id?: string
          imported_transaction_id?: string | null
          is_imported?: boolean
          is_potential_duplicate?: boolean | null
          line_sequence?: number
          raw_data?: Json | null
          source_account?: string | null
          statement_upload_id?: string
          transaction_date?: string
          transaction_type?: string | null
          updated_at?: string
          user_excluded?: boolean | null
          validation_errors?: Json | null
          was_previously_deleted?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_lines_duplicate_transaction_id_fkey"
            columns: ["duplicate_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_lines_imported_transaction_id_fkey"
            columns: ["imported_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_lines_statement_upload_id_fkey"
            columns: ["statement_upload_id"]
            isOneToOne: false
            referencedRelation: "bank_statement_uploads"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_statement_uploads: {
        Row: {
          bank_name: string | null
          connected_bank_id: string | null
          created_at: string
          error_message: string | null
          failed_transaction_count: number | null
          file_name: string | null
          file_size: number | null
          id: string
          invalid_transactions: Json | null
          processed_at: string | null
          processed_by: string | null
          raw_file_url: string | null
          raw_ocr_data: Json | null
          restaurant_id: string
          source_type: string | null
          statement_period_end: string | null
          statement_period_start: string | null
          status: string
          successful_transaction_count: number | null
          total_credits: number | null
          total_debits: number | null
          transaction_count: number | null
          updated_at: string
        }
        Insert: {
          bank_name?: string | null
          connected_bank_id?: string | null
          created_at?: string
          error_message?: string | null
          failed_transaction_count?: number | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          invalid_transactions?: Json | null
          processed_at?: string | null
          processed_by?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id: string
          source_type?: string | null
          statement_period_end?: string | null
          statement_period_start?: string | null
          status?: string
          successful_transaction_count?: number | null
          total_credits?: number | null
          total_debits?: number | null
          transaction_count?: number | null
          updated_at?: string
        }
        Update: {
          bank_name?: string | null
          connected_bank_id?: string | null
          created_at?: string
          error_message?: string | null
          failed_transaction_count?: number | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          invalid_transactions?: Json | null
          processed_at?: string | null
          processed_by?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id?: string
          source_type?: string | null
          statement_period_end?: string | null
          statement_period_start?: string | null
          status?: string
          successful_transaction_count?: number | null
          total_credits?: number | null
          total_debits?: number | null
          transaction_count?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_statement_uploads_connected_bank_id_fkey"
            columns: ["connected_bank_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_statement_uploads_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_transaction_proposals: {
        Row: {
          account_id: string | null
          action: string
          agree_count: number
          candidate_fingerprint: string | null
          candidate_id: string | null
          candidate_kind: string | null
          chosen_account_id: string | null
          confidence: string
          created_at: string
          decided_at: string | null
          decided_by: string | null
          direction: string
          fingerprint: string
          id: string
          journal_entry_id: string | null
          model: string | null
          prior: Json | null
          reason: string
          restaurant_id: string
          rule_id: string | null
          similar_ids: string[]
          source: string
          split_lines: Json | null
          status: string
          total_count: number
          transaction_id: string
          vendor_key: string | null
        }
        Insert: {
          account_id?: string | null
          action: string
          agree_count?: number
          candidate_fingerprint?: string | null
          candidate_id?: string | null
          candidate_kind?: string | null
          chosen_account_id?: string | null
          confidence: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          direction: string
          fingerprint: string
          id?: string
          journal_entry_id?: string | null
          model?: string | null
          prior?: Json | null
          reason?: string
          restaurant_id: string
          rule_id?: string | null
          similar_ids?: string[]
          source: string
          split_lines?: Json | null
          status?: string
          total_count?: number
          transaction_id: string
          vendor_key?: string | null
        }
        Update: {
          account_id?: string | null
          action?: string
          agree_count?: number
          candidate_fingerprint?: string | null
          candidate_id?: string | null
          candidate_kind?: string | null
          chosen_account_id?: string | null
          confidence?: string
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          direction?: string
          fingerprint?: string
          id?: string
          journal_entry_id?: string | null
          model?: string | null
          prior?: Json | null
          reason?: string
          restaurant_id?: string
          rule_id?: string | null
          similar_ids?: string[]
          source?: string
          split_lines?: Json | null
          status?: string
          total_count?: number
          transaction_id?: string
          vendor_key?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_transaction_proposals_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_chosen_account_id_restaurant_id_fkey"
            columns: ["chosen_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "categorization_rules"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transaction_proposals_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_transaction_splits: {
        Row: {
          amount: number
          category_id: string
          created_at: string
          description: string | null
          id: string
          segment_id: string | null
          transaction_id: string
        }
        Insert: {
          amount: number
          category_id: string
          created_at?: string
          description?: string | null
          id?: string
          segment_id?: string | null
          transaction_id: string
        }
        Update: {
          amount?: number
          category_id?: string
          created_at?: string
          description?: string | null
          id?: string
          segment_id?: string | null
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_transaction_splits_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transaction_splits_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transaction_splits_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_transactions: {
        Row: {
          ai_confidence: string | null
          ai_reasoning: string | null
          amount: number
          automation_hold: boolean
          category_id: string | null
          connected_bank_id: string
          created_at: string
          currency: string
          description: string
          duplicate_dismissed_at: string | null
          excluded_reason: string | null
          expense_invoice_upload_id: string | null
          id: string
          inventory_transaction_id: string | null
          is_categorized: boolean
          is_reconciled: boolean
          is_split: boolean
          is_transfer: boolean
          match_confidence: number | null
          matched_at: string | null
          matched_by: string | null
          merchant_name: string | null
          normalized_payee: string | null
          notes: string | null
          posted_date: string | null
          raw_data: Json | null
          receipt_id: string | null
          reconciled_at: string | null
          reconciled_by: string | null
          restaurant_id: string
          rules_evaluated_at: string
          source: string | null
          statement_upload_id: string | null
          status: Database["public"]["Enums"]["transaction_status_enum"]
          stripe_transaction_id: string
          suggested_category_id: string | null
          suggested_payee: string | null
          supplier_id: string | null
          transaction_date: string
          transaction_type: string | null
          transfer_check_pending: boolean
          transfer_counter_bank_id: string | null
          transfer_pair_id: string | null
          transfer_undone: boolean
          updated_at: string
        }
        Insert: {
          ai_confidence?: string | null
          ai_reasoning?: string | null
          amount: number
          automation_hold?: boolean
          category_id?: string | null
          connected_bank_id: string
          created_at?: string
          currency?: string
          description: string
          duplicate_dismissed_at?: string | null
          excluded_reason?: string | null
          expense_invoice_upload_id?: string | null
          id?: string
          inventory_transaction_id?: string | null
          is_categorized?: boolean
          is_reconciled?: boolean
          is_split?: boolean
          is_transfer?: boolean
          match_confidence?: number | null
          matched_at?: string | null
          matched_by?: string | null
          merchant_name?: string | null
          normalized_payee?: string | null
          notes?: string | null
          posted_date?: string | null
          raw_data?: Json | null
          receipt_id?: string | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          restaurant_id: string
          rules_evaluated_at?: string
          source?: string | null
          statement_upload_id?: string | null
          status?: Database["public"]["Enums"]["transaction_status_enum"]
          stripe_transaction_id: string
          suggested_category_id?: string | null
          suggested_payee?: string | null
          supplier_id?: string | null
          transaction_date: string
          transaction_type?: string | null
          transfer_check_pending?: boolean
          transfer_counter_bank_id?: string | null
          transfer_pair_id?: string | null
          transfer_undone?: boolean
          updated_at?: string
        }
        Update: {
          ai_confidence?: string | null
          ai_reasoning?: string | null
          amount?: number
          automation_hold?: boolean
          category_id?: string | null
          connected_bank_id?: string
          created_at?: string
          currency?: string
          description?: string
          duplicate_dismissed_at?: string | null
          excluded_reason?: string | null
          expense_invoice_upload_id?: string | null
          id?: string
          inventory_transaction_id?: string | null
          is_categorized?: boolean
          is_reconciled?: boolean
          is_split?: boolean
          is_transfer?: boolean
          match_confidence?: number | null
          matched_at?: string | null
          matched_by?: string | null
          merchant_name?: string | null
          normalized_payee?: string | null
          notes?: string | null
          posted_date?: string | null
          raw_data?: Json | null
          receipt_id?: string | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          restaurant_id?: string
          rules_evaluated_at?: string
          source?: string | null
          statement_upload_id?: string | null
          status?: Database["public"]["Enums"]["transaction_status_enum"]
          stripe_transaction_id?: string
          suggested_category_id?: string | null
          suggested_payee?: string | null
          supplier_id?: string | null
          transaction_date?: string
          transaction_type?: string | null
          transfer_check_pending?: boolean
          transfer_counter_bank_id?: string | null
          transfer_pair_id?: string | null
          transfer_undone?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_transactions_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_connected_bank_id_fkey"
            columns: ["connected_bank_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "bank_transactions_expense_invoice_upload_id_fkey"
            columns: ["expense_invoice_upload_id"]
            isOneToOne: false
            referencedRelation: "expense_invoice_uploads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_inventory_transaction_id_fkey"
            columns: ["inventory_transaction_id"]
            isOneToOne: false
            referencedRelation: "inventory_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipt_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_statement_upload_id_fkey"
            columns: ["statement_upload_id"]
            isOneToOne: false
            referencedRelation: "bank_statement_uploads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_suggested_category_id_fkey"
            columns: ["suggested_category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_transfer_pair_id_fkey"
            columns: ["transfer_pair_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      card_deposit_paid_days: {
        Row: {
          amount: number
          bank_transaction_id: string
          carried: Json
          fee: number
          item_id: string
          parts: Json
          pos_source: string
          restaurant_id: string
          rule: Json
          sale_date: string
        }
        Insert: {
          amount: number
          bank_transaction_id: string
          carried?: Json
          fee: number
          item_id: string
          parts: Json
          pos_source: string
          restaurant_id: string
          rule: Json
          sale_date: string
        }
        Update: {
          amount?: number
          bank_transaction_id?: string
          carried?: Json
          fee?: number
          item_id?: string
          parts?: Json
          pos_source?: string
          restaurant_id?: string
          rule?: Json
          sale_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "card_deposit_paid_days_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_deposit_paid_days_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      card_deposit_postings: {
        Row: {
          bank_transaction_id: string
          connected_bank_id: string | null
          entry_day: string | null
          fees: Json
          last_attempt_at: string
          lines: Json | null
          message: string | null
          needs_check: boolean
          restaurant_id: string
          status: string
        }
        Insert: {
          bank_transaction_id: string
          connected_bank_id?: string | null
          entry_day?: string | null
          fees?: Json
          last_attempt_at?: string
          lines?: Json | null
          message?: string | null
          needs_check?: boolean
          restaurant_id: string
          status: string
        }
        Update: {
          bank_transaction_id?: string
          connected_bank_id?: string | null
          entry_day?: string | null
          fees?: Json
          last_attempt_at?: string
          lines?: Json | null
          message?: string | null
          needs_check?: boolean
          restaurant_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "card_deposit_postings_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: true
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_deposit_postings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      categorization_rule_proposals: {
        Row: {
          account_id: string
          connected_bank_id: string | null
          created_at: string
          decided_at: string | null
          decided_by: string | null
          direction: string
          id: string
          restaurant_id: string
          rule_id: string | null
          status: string
          vendor_key: string
        }
        Insert: {
          account_id: string
          connected_bank_id?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          direction: string
          id?: string
          restaurant_id: string
          rule_id?: string | null
          status?: string
          vendor_key: string
        }
        Update: {
          account_id?: string
          connected_bank_id?: string | null
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          direction?: string
          id?: string
          restaurant_id?: string
          rule_id?: string | null
          status?: string
          vendor_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "categorization_rule_proposals_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "categorization_rule_proposals_connected_bank_id_restaurant_fkey"
            columns: ["connected_bank_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "categorization_rule_proposals_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "categorization_rule_proposals_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "categorization_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      categorization_rules: {
        Row: {
          amount_max: number | null
          amount_min: number | null
          applies_to: string
          apply_count: number
          auto_apply: boolean
          category_id: string | null
          connected_bank_id: string | null
          created_at: string
          description_match_type: string | null
          description_pattern: string | null
          id: string
          is_active: boolean
          is_split_rule: boolean
          item_name_match_type: string | null
          item_name_pattern: string | null
          last_applied_at: string | null
          pos_category: string | null
          priority: number
          restaurant_id: string
          rule_name: string
          segment_id: string | null
          split_categories: Json | null
          supplier_id: string | null
          transaction_type: string | null
          updated_at: string
          vendor_key: string | null
        }
        Insert: {
          amount_max?: number | null
          amount_min?: number | null
          applies_to: string
          apply_count?: number
          auto_apply?: boolean
          category_id?: string | null
          connected_bank_id?: string | null
          created_at?: string
          description_match_type?: string | null
          description_pattern?: string | null
          id?: string
          is_active?: boolean
          is_split_rule?: boolean
          item_name_match_type?: string | null
          item_name_pattern?: string | null
          last_applied_at?: string | null
          pos_category?: string | null
          priority?: number
          restaurant_id: string
          rule_name: string
          segment_id?: string | null
          split_categories?: Json | null
          supplier_id?: string | null
          transaction_type?: string | null
          updated_at?: string
          vendor_key?: string | null
        }
        Update: {
          amount_max?: number | null
          amount_min?: number | null
          applies_to?: string
          apply_count?: number
          auto_apply?: boolean
          category_id?: string | null
          connected_bank_id?: string | null
          created_at?: string
          description_match_type?: string | null
          description_pattern?: string | null
          id?: string
          is_active?: boolean
          is_split_rule?: boolean
          item_name_match_type?: string | null
          item_name_pattern?: string | null
          last_applied_at?: string | null
          pos_category?: string | null
          priority?: number
          restaurant_id?: string
          rule_name?: string
          segment_id?: string | null
          split_categories?: Json | null
          supplier_id?: string | null
          transaction_type?: string | null
          updated_at?: string
          vendor_key?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "categorization_rules_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "categorization_rules_connected_bank_fkey"
            columns: ["connected_bank_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "categorization_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "categorization_rules_segment_fkey"
            columns: ["segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "categorization_rules_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      chart_of_accounts: {
        Row: {
          account_code: string
          account_name: string
          account_subtype:
            | Database["public"]["Enums"]["account_subtype_enum"]
            | null
          account_type: Database["public"]["Enums"]["account_type_enum"]
          created_at: string
          current_balance: number
          default_segment_id: string | null
          description: string | null
          id: string
          is_active: boolean
          is_system_account: boolean
          location_code: string | null
          normal_balance: string
          parent_account_id: string | null
          report_section: string | null
          restaurant_id: string
          shared_segment_id: string | null
          updated_at: string
        }
        Insert: {
          account_code: string
          account_name: string
          account_subtype?:
            | Database["public"]["Enums"]["account_subtype_enum"]
            | null
          account_type: Database["public"]["Enums"]["account_type_enum"]
          created_at?: string
          current_balance?: number
          default_segment_id?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_system_account?: boolean
          location_code?: string | null
          normal_balance: string
          parent_account_id?: string | null
          report_section?: string | null
          restaurant_id: string
          shared_segment_id?: string | null
          updated_at?: string
        }
        Update: {
          account_code?: string
          account_name?: string
          account_subtype?:
            | Database["public"]["Enums"]["account_subtype_enum"]
            | null
          account_type?: Database["public"]["Enums"]["account_type_enum"]
          created_at?: string
          current_balance?: number
          default_segment_id?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_system_account?: boolean
          location_code?: string | null
          normal_balance?: string
          parent_account_id?: string | null
          report_section?: string | null
          restaurant_id?: string
          shared_segment_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "chart_of_accounts_default_segment_fkey"
            columns: ["default_segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "chart_of_accounts_parent_account_id_fkey"
            columns: ["parent_account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chart_of_accounts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chart_of_accounts_shared_segment_fkey"
            columns: ["shared_segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      check_audit_log: {
        Row: {
          action: string
          amount: number
          check_bank_account_id: string | null
          check_number: number
          created_at: string
          id: string
          issue_date: string
          memo: string | null
          payee_name: string
          pending_outflow_id: string | null
          performed_at: string
          performed_by: string | null
          restaurant_id: string
          void_reason: string | null
        }
        Insert: {
          action: string
          amount: number
          check_bank_account_id?: string | null
          check_number: number
          created_at?: string
          id?: string
          issue_date: string
          memo?: string | null
          payee_name: string
          pending_outflow_id?: string | null
          performed_at?: string
          performed_by?: string | null
          restaurant_id: string
          void_reason?: string | null
        }
        Update: {
          action?: string
          amount?: number
          check_bank_account_id?: string | null
          check_number?: number
          created_at?: string
          id?: string
          issue_date?: string
          memo?: string | null
          payee_name?: string
          pending_outflow_id?: string | null
          performed_at?: string
          performed_by?: string | null
          restaurant_id?: string
          void_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "check_audit_log_check_bank_account_id_fkey"
            columns: ["check_bank_account_id"]
            isOneToOne: false
            referencedRelation: "check_bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_audit_log_pending_outflow_id_fkey"
            columns: ["pending_outflow_id"]
            isOneToOne: false
            referencedRelation: "pending_outflows"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_audit_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      check_bank_accounts: {
        Row: {
          account_name: string
          account_number_encrypted: string | null
          account_number_last4: string | null
          bank_name: string | null
          connected_bank_id: string | null
          created_at: string
          id: string
          is_active: boolean
          is_default: boolean
          next_check_number: number
          print_bank_info: boolean
          restaurant_id: string
          routing_number: string | null
          updated_at: string
        }
        Insert: {
          account_name: string
          account_number_encrypted?: string | null
          account_number_last4?: string | null
          bank_name?: string | null
          connected_bank_id?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          is_default?: boolean
          next_check_number?: number
          print_bank_info?: boolean
          restaurant_id: string
          routing_number?: string | null
          updated_at?: string
        }
        Update: {
          account_name?: string
          account_number_encrypted?: string | null
          account_number_last4?: string | null
          bank_name?: string | null
          connected_bank_id?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          is_default?: boolean
          next_check_number?: number
          print_bank_info?: boolean
          restaurant_id?: string
          routing_number?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_bank_accounts_connected_bank_id_fkey"
            columns: ["connected_bank_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "check_bank_accounts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      check_settings: {
        Row: {
          business_address_line1: string | null
          business_address_line2: string | null
          business_city: string | null
          business_name: string
          business_state: string | null
          business_zip: string | null
          created_at: string
          id: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          business_address_line1?: string | null
          business_address_line2?: string | null
          business_city?: string | null
          business_name: string
          business_state?: string | null
          business_zip?: string | null
          created_at?: string
          id?: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          business_address_line1?: string | null
          business_address_line2?: string | null
          business_city?: string | null
          business_name?: string
          business_state?: string | null
          business_zip?: string | null
          created_at?: string
          id?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "check_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      clover_connections: {
        Row: {
          access_token: string
          connected_at: string
          created_at: string
          environment: string
          expires_at: string | null
          id: string
          merchant_id: string
          refresh_token: string | null
          region: string
          restaurant_id: string
          scopes: string[]
          updated_at: string
        }
        Insert: {
          access_token: string
          connected_at?: string
          created_at?: string
          environment?: string
          expires_at?: string | null
          id?: string
          merchant_id: string
          refresh_token?: string | null
          region?: string
          restaurant_id: string
          scopes?: string[]
          updated_at?: string
        }
        Update: {
          access_token?: string
          connected_at?: string
          created_at?: string
          environment?: string
          expires_at?: string | null
          id?: string
          merchant_id?: string
          refresh_token?: string | null
          region?: string
          restaurant_id?: string
          scopes?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clover_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      clover_locations: {
        Row: {
          address: Json | null
          connection_id: string
          created_at: string
          currency: string | null
          id: string
          location_id: string
          name: string
          restaurant_id: string
          timezone: string | null
          updated_at: string
        }
        Insert: {
          address?: Json | null
          connection_id: string
          created_at?: string
          currency?: string | null
          id?: string
          location_id: string
          name: string
          restaurant_id: string
          timezone?: string | null
          updated_at?: string
        }
        Update: {
          address?: Json | null
          connection_id?: string
          created_at?: string
          currency?: string | null
          id?: string
          location_id?: string
          name?: string
          restaurant_id?: string
          timezone?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clover_locations_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "clover_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clover_locations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      clover_order_line_items: {
        Row: {
          alternate_name: string | null
          category_id: string | null
          created_at: string
          id: string
          is_revenue: boolean | null
          item_id: string | null
          line_item_id: string
          name: string
          note: string | null
          order_id: string
          price: number | null
          printed: boolean | null
          raw_json: Json | null
          restaurant_id: string
          unit_quantity: number | null
          updated_at: string
        }
        Insert: {
          alternate_name?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          is_revenue?: boolean | null
          item_id?: string | null
          line_item_id: string
          name: string
          note?: string | null
          order_id: string
          price?: number | null
          printed?: boolean | null
          raw_json?: Json | null
          restaurant_id: string
          unit_quantity?: number | null
          updated_at?: string
        }
        Update: {
          alternate_name?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          is_revenue?: boolean | null
          item_id?: string | null
          line_item_id?: string
          name?: string
          note?: string | null
          order_id?: string
          price?: number | null
          printed?: boolean | null
          raw_json?: Json | null
          restaurant_id?: string
          unit_quantity?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clover_order_line_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      clover_orders: {
        Row: {
          closed_time: string | null
          created_at: string
          created_time: string | null
          discount_amount: number | null
          employee_id: string | null
          id: string
          merchant_id: string
          modified_time: string | null
          order_id: string
          raw_json: Json | null
          restaurant_id: string
          service_charge_amount: number | null
          service_date: string | null
          state: string | null
          synced_at: string
          tax_amount: number | null
          tip_amount: number | null
          total: number | null
          updated_at: string
        }
        Insert: {
          closed_time?: string | null
          created_at?: string
          created_time?: string | null
          discount_amount?: number | null
          employee_id?: string | null
          id?: string
          merchant_id: string
          modified_time?: string | null
          order_id: string
          raw_json?: Json | null
          restaurant_id: string
          service_charge_amount?: number | null
          service_date?: string | null
          state?: string | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          total?: number | null
          updated_at?: string
        }
        Update: {
          closed_time?: string | null
          created_at?: string
          created_time?: string | null
          discount_amount?: number | null
          employee_id?: string | null
          id?: string
          merchant_id?: string
          modified_time?: string | null
          order_id?: string
          raw_json?: Json | null
          restaurant_id?: string
          service_charge_amount?: number | null
          service_date?: string | null
          state?: string | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          total?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clover_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      commission_rules: {
        Row: {
          created_at: string
          created_by: string | null
          effective_from: string
          id: string
          item_key: string | null
          item_name: string
          rate: number
          rate_type: string
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          effective_from: string
          id?: string
          item_key?: string | null
          item_name: string
          rate?: number
          rate_type: string
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          effective_from?: string
          id?: string
          item_key?: string | null
          item_name?: string
          rate?: number
          rate_type?: string
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "commission_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      connected_banks: {
        Row: {
          account_mask: string | null
          connected_at: string
          created_at: string
          data_current_through: string | null
          deactivated_at: string | null
          disconnected_at: string | null
          id: string
          institution_logo_url: string | null
          institution_name: string
          last_sync_at: string | null
          ledger_account_id: string | null
          restaurant_id: string
          status: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id: string
          sync_error: string | null
          transactions_stored_at: string | null
          transactions_synced_at: string | null
          updated_at: string
        }
        Insert: {
          account_mask?: string | null
          connected_at?: string
          created_at?: string
          data_current_through?: string | null
          deactivated_at?: string | null
          disconnected_at?: string | null
          id?: string
          institution_logo_url?: string | null
          institution_name: string
          last_sync_at?: string | null
          ledger_account_id?: string | null
          restaurant_id: string
          status?: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id: string
          sync_error?: string | null
          transactions_stored_at?: string | null
          transactions_synced_at?: string | null
          updated_at?: string
        }
        Update: {
          account_mask?: string | null
          connected_at?: string
          created_at?: string
          data_current_through?: string | null
          deactivated_at?: string | null
          disconnected_at?: string | null
          id?: string
          institution_logo_url?: string | null
          institution_name?: string
          last_sync_at?: string | null
          ledger_account_id?: string | null
          restaurant_id?: string
          status?: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id?: string
          sync_error?: string | null
          transactions_stored_at?: string | null
          transactions_synced_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "connected_banks_ledger_account_fkey"
            columns: ["ledger_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "connected_banks_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      csv_mapping_templates: {
        Row: {
          column_mappings: Json
          created_at: string | null
          csv_headers: string[]
          id: string
          restaurant_id: string
          template_name: string
          updated_at: string | null
        }
        Insert: {
          column_mappings: Json
          created_at?: string | null
          csv_headers: string[]
          id?: string
          restaurant_id: string
          template_name: string
          updated_at?: string | null
        }
        Update: {
          column_mappings?: Json
          created_at?: string | null
          csv_headers?: string[]
          id?: string
          restaurant_id?: string
          template_name?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "csv_mapping_templates_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          billing_address_city: string | null
          billing_address_country: string | null
          billing_address_line1: string | null
          billing_address_line2: string | null
          billing_address_postal_code: string | null
          billing_address_state: string | null
          created_at: string
          created_by: string | null
          email: string | null
          id: string
          name: string
          notes: string | null
          phone: string | null
          restaurant_id: string
          stripe_customer_id: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          billing_address_city?: string | null
          billing_address_country?: string | null
          billing_address_line1?: string | null
          billing_address_line2?: string | null
          billing_address_postal_code?: string | null
          billing_address_state?: string | null
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          name: string
          notes?: string | null
          phone?: string | null
          restaurant_id: string
          stripe_customer_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          billing_address_city?: string | null
          billing_address_country?: string | null
          billing_address_line1?: string | null
          billing_address_line2?: string | null
          billing_address_postal_code?: string | null
          billing_address_state?: string | null
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          name?: string
          notes?: string | null
          phone?: string | null
          restaurant_id?: string
          stripe_customer_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customers_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_food_costs: {
        Row: {
          created_at: string
          date: string
          id: string
          inventory_adjustments: number
          purchases: number
          restaurant_id: string
          source: string
          total_food_cost: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          date: string
          id?: string
          inventory_adjustments?: number
          purchases?: number
          restaurant_id: string
          source?: string
          total_food_cost?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          date?: string
          id?: string
          inventory_adjustments?: number
          purchases?: number
          restaurant_id?: string
          source?: string
          total_food_cost?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_food_costs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_labor_allocations: {
        Row: {
          allocated_cost: number
          compensation_type: string
          created_at: string | null
          date: string
          employee_id: string
          id: string
          notes: string | null
          restaurant_id: string
          source: string | null
          updated_at: string | null
        }
        Insert: {
          allocated_cost?: number
          compensation_type: string
          created_at?: string | null
          date: string
          employee_id: string
          id?: string
          notes?: string | null
          restaurant_id: string
          source?: string | null
          updated_at?: string | null
        }
        Update: {
          allocated_cost?: number
          compensation_type?: string
          created_at?: string | null
          date?: string
          employee_id?: string
          id?: string
          notes?: string | null
          restaurant_id?: string
          source?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "daily_labor_allocations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_labor_allocations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_labor_allocations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_labor_allocations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "daily_labor_allocations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_labor_costs: {
        Row: {
          benefits: number
          created_at: string
          date: string
          hourly_wages: number
          id: string
          restaurant_id: string
          salary_wages: number
          source: string
          total_hours: number | null
          total_labor_cost: number | null
          updated_at: string
        }
        Insert: {
          benefits?: number
          created_at?: string
          date: string
          hourly_wages?: number
          id?: string
          restaurant_id: string
          salary_wages?: number
          source?: string
          total_hours?: number | null
          total_labor_cost?: number | null
          updated_at?: string
        }
        Update: {
          benefits?: number
          created_at?: string
          date?: string
          hourly_wages?: number
          id?: string
          restaurant_id?: string
          salary_wages?: number
          source?: string
          total_hours?: number | null
          total_labor_cost?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_labor_costs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_pnl: {
        Row: {
          created_at: string
          date: string
          food_cost: number
          food_cost_percentage: number | null
          gross_profit: number | null
          id: string
          labor_cost: number
          labor_cost_percentage: number | null
          net_revenue: number
          prime_cost: number | null
          prime_cost_percentage: number | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          date: string
          food_cost?: number
          food_cost_percentage?: number | null
          gross_profit?: number | null
          id?: string
          labor_cost?: number
          labor_cost_percentage?: number | null
          net_revenue?: number
          prime_cost?: number | null
          prime_cost_percentage?: number | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          date?: string
          food_cost?: number
          food_cost_percentage?: number | null
          gross_profit?: number | null
          id?: string
          labor_cost?: number
          labor_cost_percentage?: number | null
          net_revenue?: number
          prime_cost?: number | null
          prime_cost_percentage?: number | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_pnl_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      daily_sales: {
        Row: {
          comps: number
          created_at: string
          date: string
          discounts: number
          gross_revenue: number
          id: string
          net_revenue: number | null
          restaurant_id: string
          source: string
          transaction_count: number | null
          updated_at: string
        }
        Insert: {
          comps?: number
          created_at?: string
          date: string
          discounts?: number
          gross_revenue?: number
          id?: string
          net_revenue?: number | null
          restaurant_id: string
          source?: string
          transaction_count?: number | null
          updated_at?: string
        }
        Update: {
          comps?: number
          created_at?: string
          date?: string
          discounts?: number
          gross_revenue?: number
          id?: string
          net_revenue?: number | null
          restaurant_id?: string
          source?: string
          transaction_count?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "daily_sales_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      deleted_bank_transactions: {
        Row: {
          amount: number
          connected_bank_id: string
          currency: string | null
          deleted_at: string
          deleted_by: string | null
          description: string | null
          external_transaction_id: string | null
          fingerprint: string
          id: string
          merchant_name: string | null
          raw: Json | null
          restaurant_id: string
          source: string
          transaction_date: string
        }
        Insert: {
          amount: number
          connected_bank_id: string
          currency?: string | null
          deleted_at?: string
          deleted_by?: string | null
          description?: string | null
          external_transaction_id?: string | null
          fingerprint: string
          id?: string
          merchant_name?: string | null
          raw?: Json | null
          restaurant_id: string
          source?: string
          transaction_date: string
        }
        Update: {
          amount?: number
          connected_bank_id?: string
          currency?: string | null
          deleted_at?: string
          deleted_by?: string | null
          description?: string | null
          external_transaction_id?: string | null
          fingerprint?: string
          id?: string
          merchant_name?: string | null
          raw?: Json | null
          restaurant_id?: string
          source?: string
          transaction_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "deleted_bank_transactions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      deposit_match_due: {
        Row: {
          id: number
          restaurant_id: string
          sale_date: string
        }
        Insert: {
          id?: never
          restaurant_id: string
          sale_date: string
        }
        Update: {
          id?: never
          restaurant_id?: string
          sale_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "deposit_match_due_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      deposit_match_items: {
        Row: {
          business_date: string
          computed_at: string | null
          created_at: string
          expected_amount: number
          fee_amount: number
          id: string
          parts: Json | null
          received_amount: number
          resolution: string | null
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          restaurant_id: string
          rule_id: string
          source_row_count: number
          status: string
          status_reason: string | null
          updated_at: string
        }
        Insert: {
          business_date: string
          computed_at?: string | null
          created_at?: string
          expected_amount?: number
          fee_amount?: number
          id?: string
          parts?: Json | null
          received_amount?: number
          resolution?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id: string
          rule_id: string
          source_row_count?: number
          status?: string
          status_reason?: string | null
          updated_at?: string
        }
        Update: {
          business_date?: string
          computed_at?: string | null
          created_at?: string
          expected_amount?: number
          fee_amount?: number
          id?: string
          parts?: Json | null
          received_amount?: number
          resolution?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id?: string
          rule_id?: string
          source_row_count?: number
          status?: string
          status_reason?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deposit_match_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deposit_match_items_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "deposit_match_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      deposit_match_links: {
        Row: {
          allocated_amount: number
          bank_transaction_id: string
          created_at: string
          id: string
          item_id: string
          match_reason: string | null
          method: string
          restaurant_id: string
          state: string
          updated_at: string
        }
        Insert: {
          allocated_amount: number
          bank_transaction_id: string
          created_at?: string
          id?: string
          item_id: string
          match_reason?: string | null
          method: string
          restaurant_id: string
          state?: string
          updated_at?: string
        }
        Update: {
          allocated_amount?: number
          bank_transaction_id?: string
          created_at?: string
          id?: string
          item_id?: string
          match_reason?: string | null
          method?: string
          restaurant_id?: string
          state?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deposit_match_links_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deposit_match_links_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "deposit_match_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deposit_match_links_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      deposit_match_rules: {
        Row: {
          active: boolean
          amount_tolerance: number
          amount_tolerance_pct: number
          connected_bank_id: string
          created_at: string
          descriptor_pattern: string | null
          fee_pct_max: number
          fee_pct_min: number
          id: string
          lag_days_max: number
          lag_days_min: number
          pos_source: string
          rail: string
          restaurant_id: string
          settlement: string
          source_config: Json
          updated_at: string
        }
        Insert: {
          active?: boolean
          amount_tolerance?: number
          amount_tolerance_pct?: number
          connected_bank_id: string
          created_at?: string
          descriptor_pattern?: string | null
          fee_pct_max?: number
          fee_pct_min?: number
          id?: string
          lag_days_max: number
          lag_days_min: number
          pos_source: string
          rail: string
          restaurant_id: string
          settlement: string
          source_config?: Json
          updated_at?: string
        }
        Update: {
          active?: boolean
          amount_tolerance?: number
          amount_tolerance_pct?: number
          connected_bank_id?: string
          created_at?: string
          descriptor_pattern?: string | null
          fee_pct_max?: number
          fee_pct_min?: number
          id?: string
          lag_days_max?: number
          lag_days_min?: number
          pos_source?: string
          rail?: string
          restaurant_id?: string
          settlement?: string
          source_config?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deposit_match_rules_connected_bank_id_fkey"
            columns: ["connected_bank_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deposit_match_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      device_tokens: {
        Row: {
          created_at: string
          id: string
          platform: string
          restaurant_id: string
          token: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          platform: string
          restaurant_id: string
          token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          platform?: string
          restaurant_id?: string
          token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_tokens_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      email_unsubscribes: {
        Row: {
          id: string
          list: string
          source: string | null
          unsubscribed_at: string
          user_id: string
        }
        Insert: {
          id?: string
          list: string
          source?: string | null
          unsubscribed_at?: string
          user_id: string
        }
        Update: {
          id?: string
          list?: string
          source?: string | null
          unsubscribed_at?: string
          user_id?: string
        }
        Relationships: []
      }
      employee_availability: {
        Row: {
          created_at: string | null
          day_of_week: number
          employee_id: string
          end_time: string | null
          end_time_local: string | null
          id: string
          is_available: boolean
          notes: string | null
          restaurant_id: string
          start_time: string | null
          start_time_local: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          day_of_week: number
          employee_id: string
          end_time?: string | null
          end_time_local?: string | null
          id?: string
          is_available?: boolean
          notes?: string | null
          restaurant_id: string
          start_time?: string | null
          start_time_local?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          day_of_week?: number
          employee_id?: string
          end_time?: string | null
          end_time_local?: string | null
          id?: string
          is_available?: boolean
          notes?: string | null
          restaurant_id?: string
          start_time?: string | null
          start_time_local?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employee_availability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_availability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_availability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_availability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_availability_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_compensation_history: {
        Row: {
          amount_cents: number
          compensation_type: string
          created_at: string | null
          effective_date: string
          employee_id: string
          id: string
          pay_period_type: string | null
          restaurant_id: string
        }
        Insert: {
          amount_cents: number
          compensation_type: string
          created_at?: string | null
          effective_date: string
          employee_id: string
          id?: string
          pay_period_type?: string | null
          restaurant_id: string
        }
        Update: {
          amount_cents?: number
          compensation_type?: string
          created_at?: string | null
          effective_date?: string
          employee_id?: string
          id?: string
          pay_period_type?: string | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_compensation_history_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_compensation_history_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_compensation_history_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_compensation_history_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_compensation_history_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_integration_mappings: {
        Row: {
          created_at: string
          employee_id: string
          external_metadata: Json | null
          external_user_id: string
          external_user_name: string | null
          id: string
          integration_type: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          employee_id: string
          external_metadata?: Json | null
          external_user_id: string
          external_user_name?: string | null
          id?: string
          integration_type: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          external_metadata?: Json | null
          external_user_id?: string
          external_user_name?: string | null
          id?: string
          integration_type?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_integration_mappings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_integration_mappings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_integration_mappings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_integration_mappings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_integration_mappings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_pins: {
        Row: {
          created_at: string
          created_by: string | null
          employee_id: string
          force_reset: boolean
          id: string
          last_used_at: string | null
          min_length: number
          pin_hash: string
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          employee_id: string
          force_reset?: boolean
          id?: string
          last_used_at?: string | null
          min_length?: number
          pin_hash: string
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          employee_id?: string
          force_reset?: boolean
          id?: string
          last_used_at?: string | null
          min_length?: number
          pin_hash?: string
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employee_pins_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_pins_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_pins_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_pins_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_pins_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_tips: {
        Row: {
          created_at: string
          created_by: string | null
          employee_id: string
          id: string
          notes: string | null
          recorded_at: string
          restaurant_id: string
          shift_id: string | null
          tip_amount: number
          tip_date: string
          tip_source: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          employee_id: string
          id?: string
          notes?: string | null
          recorded_at?: string
          restaurant_id: string
          shift_id?: string | null
          tip_amount?: number
          tip_date?: string
          tip_source: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          employee_id?: string
          id?: string
          notes?: string | null
          recorded_at?: string
          restaurant_id?: string
          shift_id?: string | null
          tip_amount?: number
          tip_date?: string
          tip_source?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_tips_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_tips_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_tips_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_tips_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_tips_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_tips_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      employees: {
        Row: {
          allocate_daily: boolean | null
          area: string | null
          compensation_type: string
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          daily_rate_amount: number | null
          daily_rate_reference_days: number | null
          daily_rate_reference_weekly: number | null
          date_of_birth: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivation_reason: string | null
          email: string | null
          employment_type: string
          exempt_changed_at: string | null
          exempt_changed_by: string | null
          hire_date: string | null
          hourly_rate: number
          id: string
          is_active: boolean
          is_exempt: boolean
          last_active_date: string | null
          name: string
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string
          reactivated_at: string | null
          reactivated_by: string | null
          requires_time_punch: boolean | null
          restaurant_id: string
          salary_amount: number | null
          status: string
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          allocate_daily?: boolean | null
          area?: string | null
          compensation_type?: string
          contractor_payment_amount?: number | null
          contractor_payment_interval?: string | null
          created_at?: string | null
          daily_rate_amount?: number | null
          daily_rate_reference_days?: number | null
          daily_rate_reference_weekly?: number | null
          date_of_birth?: string | null
          deactivated_at?: string | null
          deactivated_by?: string | null
          deactivation_reason?: string | null
          email?: string | null
          employment_type?: string
          exempt_changed_at?: string | null
          exempt_changed_by?: string | null
          hire_date?: string | null
          hourly_rate?: number
          id?: string
          is_active?: boolean
          is_exempt?: boolean
          last_active_date?: string | null
          name: string
          notes?: string | null
          pay_period_type?: string | null
          phone?: string | null
          position: string
          reactivated_at?: string | null
          reactivated_by?: string | null
          requires_time_punch?: boolean | null
          restaurant_id: string
          salary_amount?: number | null
          status?: string
          termination_date?: string | null
          tip_eligible?: boolean | null
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          allocate_daily?: boolean | null
          area?: string | null
          compensation_type?: string
          contractor_payment_amount?: number | null
          contractor_payment_interval?: string | null
          created_at?: string | null
          daily_rate_amount?: number | null
          daily_rate_reference_days?: number | null
          daily_rate_reference_weekly?: number | null
          date_of_birth?: string | null
          deactivated_at?: string | null
          deactivated_by?: string | null
          deactivation_reason?: string | null
          email?: string | null
          employment_type?: string
          exempt_changed_at?: string | null
          exempt_changed_by?: string | null
          hire_date?: string | null
          hourly_rate?: number
          id?: string
          is_active?: boolean
          is_exempt?: boolean
          last_active_date?: string | null
          name?: string
          notes?: string | null
          pay_period_type?: string | null
          phone?: string | null
          position?: string
          reactivated_at?: string | null
          reactivated_by?: string | null
          requires_time_punch?: boolean | null
          restaurant_id?: string
          salary_amount?: number | null
          status?: string
          termination_date?: string | null
          tip_eligible?: boolean | null
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      enterprise_settings: {
        Row: {
          auto_provisioning: boolean
          created_at: string
          default_role: string | null
          id: string
          restaurant_id: string
          scim_enabled: boolean
          scim_endpoint: string | null
          scim_token: string | null
          sso_domain: string | null
          sso_enabled: boolean
          sso_provider: string | null
          updated_at: string
        }
        Insert: {
          auto_provisioning?: boolean
          created_at?: string
          default_role?: string | null
          id?: string
          restaurant_id: string
          scim_enabled?: boolean
          scim_endpoint?: string | null
          scim_token?: string | null
          sso_domain?: string | null
          sso_enabled?: boolean
          sso_provider?: string | null
          updated_at?: string
        }
        Update: {
          auto_provisioning?: boolean
          created_at?: string
          default_role?: string | null
          id?: string
          restaurant_id?: string
          scim_enabled?: boolean
          scim_endpoint?: string | null
          scim_token?: string | null
          sso_domain?: string | null
          sso_enabled?: boolean
          sso_provider?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      expense_invoice_uploads: {
        Row: {
          created_at: string
          due_date: string | null
          error_message: string | null
          field_confidence: Json | null
          file_name: string | null
          file_size: number | null
          id: string
          invoice_date: string | null
          invoice_number: string | null
          pending_outflow_id: string | null
          processed_at: string | null
          processed_by: string | null
          raw_file_url: string | null
          raw_ocr_data: Json | null
          restaurant_id: string
          status: string
          total_amount: number | null
          updated_at: string
          vendor_name: string | null
        }
        Insert: {
          created_at?: string
          due_date?: string | null
          error_message?: string | null
          field_confidence?: Json | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          pending_outflow_id?: string | null
          processed_at?: string | null
          processed_by?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id: string
          status?: string
          total_amount?: number | null
          updated_at?: string
          vendor_name?: string | null
        }
        Update: {
          created_at?: string
          due_date?: string | null
          error_message?: string | null
          field_confidence?: Json | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          invoice_date?: string | null
          invoice_number?: string | null
          pending_outflow_id?: string | null
          processed_at?: string | null
          processed_by?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id?: string
          status?: string
          total_amount?: number | null
          updated_at?: string
          vendor_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "expense_invoice_uploads_pending_outflow_id_fkey"
            columns: ["pending_outflow_id"]
            isOneToOne: false
            referencedRelation: "pending_outflows"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expense_invoice_uploads_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      expense_suggestion_dismissals: {
        Row: {
          action: string
          created_at: string
          id: string
          restaurant_id: string
          snoozed_until: string | null
          suggestion_key: string
          updated_at: string
        }
        Insert: {
          action: string
          created_at?: string
          id?: string
          restaurant_id: string
          snoozed_until?: string | null
          suggestion_key: string
          updated_at?: string
        }
        Update: {
          action?: string
          created_at?: string
          id?: string
          restaurant_id?: string
          snoozed_until?: string | null
          suggestion_key?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "expense_suggestion_dismissals_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_mode_log: {
        Row: {
          changed_at: string
          feature_key: string
          gate: Json | null
          id: number
          new_mode: string | null
          old_mode: string | null
          reason: string
          restaurant_id: string | null
          role: string | null
        }
        Insert: {
          changed_at?: string
          feature_key: string
          gate?: Json | null
          id?: never
          new_mode?: string | null
          old_mode?: string | null
          reason: string
          restaurant_id?: string | null
          role?: string | null
        }
        Update: {
          changed_at?: string
          feature_key?: string
          gate?: Json | null
          id?: never
          new_mode?: string | null
          old_mode?: string | null
          reason?: string
          restaurant_id?: string | null
          role?: string | null
        }
        Relationships: []
      }
      feature_releases: {
        Row: {
          feature_key: string
          mode: string
          restaurant_id: string | null
          stopped_by_product: boolean
          updated_at: string
        }
        Insert: {
          feature_key: string
          mode?: string
          restaurant_id?: string | null
          stopped_by_product?: boolean
          updated_at?: string
        }
        Update: {
          feature_key?: string
          mode?: string
          restaurant_id?: string | null
          stopped_by_product?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "feature_releases_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_status: {
        Row: {
          feature_key: string
          status: string
          updated_at: string
        }
        Insert: {
          feature_key: string
          status: string
          updated_at?: string
        }
        Update: {
          feature_key?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      feature_trials: {
        Row: {
          feature_key: string
          restaurant_id: string
          role: string
          updated_at: string
        }
        Insert: {
          feature_key: string
          restaurant_id: string
          role: string
          updated_at?: string
        }
        Update: {
          feature_key?: string
          restaurant_id?: string
          role?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "feature_trials_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      financial_statement_cache: {
        Row: {
          end_date: string
          generated_at: string
          id: string
          restaurant_id: string
          start_date: string
          statement_data: Json
          statement_type: string
        }
        Insert: {
          end_date: string
          generated_at?: string
          id?: string
          restaurant_id: string
          start_date: string
          statement_data: Json
          statement_type: string
        }
        Update: {
          end_date?: string
          generated_at?: string
          id?: string
          restaurant_id?: string
          start_date?: string
          statement_data?: Json
          statement_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_statement_cache_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      fiscal_periods: {
        Row: {
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          is_closed: boolean
          period_end: string
          period_start: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          is_closed?: boolean
          period_end: string
          period_start: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          is_closed?: boolean
          period_end?: string
          period_start?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fiscal_periods_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_connections: {
        Row: {
          api_key: string | null
          api_secret_encrypted: string | null
          check_rule_from: string
          connection_status: string
          consecutive_failures: number
          created_at: string
          db_catalog: string | null
          db_server: string | null
          environment: string
          id: string
          initial_sync_done: boolean
          is_active: boolean
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          mid: string | null
          next_attempt_at: string | null
          owner_backfill_cursor: number
          owner_backfill_done: boolean
          password_encrypted: string | null
          report_base_url: string | null
          report_path: string | null
          report_user_id: string | null
          restaurant_id: string
          revenue_center: string | null
          store_id: string
          sync_cursor: number
          sync_interval_minutes: number
          timezone: string
          updated_at: string
          username: string | null
        }
        Insert: {
          api_key?: string | null
          api_secret_encrypted?: string | null
          check_rule_from?: string
          connection_status?: string
          consecutive_failures?: number
          created_at?: string
          db_catalog?: string | null
          db_server?: string | null
          environment?: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          mid?: string | null
          next_attempt_at?: string | null
          owner_backfill_cursor?: number
          owner_backfill_done?: boolean
          password_encrypted?: string | null
          report_base_url?: string | null
          report_path?: string | null
          report_user_id?: string | null
          restaurant_id: string
          revenue_center?: string | null
          store_id: string
          sync_cursor?: number
          sync_interval_minutes?: number
          timezone?: string
          updated_at?: string
          username?: string | null
        }
        Update: {
          api_key?: string | null
          api_secret_encrypted?: string | null
          check_rule_from?: string
          connection_status?: string
          consecutive_failures?: number
          created_at?: string
          db_catalog?: string | null
          db_server?: string | null
          environment?: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          mid?: string | null
          next_attempt_at?: string | null
          owner_backfill_cursor?: number
          owner_backfill_done?: boolean
          password_encrypted?: string | null
          report_base_url?: string | null
          report_path?: string | null
          report_user_id?: string | null
          restaurant_id?: string
          revenue_center?: string | null
          store_id?: string
          sync_cursor?: number
          sync_interval_minutes?: number
          timezone?: string
          updated_at?: string
          username?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "focus_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_daily_reports: {
        Row: {
          business_date: string
          fetched_at: string
          id: string
          items_json: Json
          net_sales: number | null
          order_types_json: Json
          payments_json: Json
          raw_totals_json: Json
          refunds: number | null
          restaurant_id: string
          retained_tips: number | null
          revenue_center: string
          subtotal_discounts: number | null
          total_payments: number | null
          total_sales: number | null
          total_tax: number | null
        }
        Insert: {
          business_date: string
          fetched_at?: string
          id?: string
          items_json?: Json
          net_sales?: number | null
          order_types_json?: Json
          payments_json?: Json
          raw_totals_json?: Json
          refunds?: number | null
          restaurant_id: string
          retained_tips?: number | null
          revenue_center?: string
          subtotal_discounts?: number | null
          total_payments?: number | null
          total_sales?: number | null
          total_tax?: number | null
        }
        Update: {
          business_date?: string
          fetched_at?: string
          id?: string
          items_json?: Json
          net_sales?: number | null
          order_types_json?: Json
          payments_json?: Json
          raw_totals_json?: Json
          refunds?: number | null
          restaurant_id?: string
          retained_tips?: number | null
          revenue_center?: string
          subtotal_discounts?: number | null
          total_payments?: number | null
          total_sales?: number | null
          total_tax?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "focus_daily_reports_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_datafeed_state: {
        Row: {
          business_date: string
          checks_bytes: number
          checks_sha256: string
          fetched_at: string
          restaurant_id: string
        }
        Insert: {
          business_date: string
          checks_bytes: number
          checks_sha256: string
          fetched_at?: string
          restaurant_id: string
        }
        Update: {
          business_date?: string
          checks_bytes?: number
          checks_sha256?: string
          fetched_at?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "focus_datafeed_state_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_day_feeds: {
        Row: {
          business_date: string
          checks: Json
          fetched_at: string
          restaurant_id: string
        }
        Insert: {
          business_date: string
          checks: Json
          fetched_at: string
          restaurant_id: string
        }
        Update: {
          business_date?: string
          checks?: Json
          fetched_at?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "focus_day_feeds_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_order_items: {
        Row: {
          business_date: string
          created_at: string
          discount_amount: number
          feed_fetched_at: string | null
          focus_check_id: string
          id: string
          is_modifier: boolean
          item_code: string | null
          item_key: string
          name: string | null
          parent_key: string | null
          pos_employee_id: string | null
          pos_employee_name: string | null
          price: number | null
          record_number: string | null
          report_group_id: string | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          business_date: string
          created_at?: string
          discount_amount?: number
          feed_fetched_at?: string | null
          focus_check_id: string
          id?: string
          is_modifier?: boolean
          item_code?: string | null
          item_key: string
          name?: string | null
          parent_key?: string | null
          pos_employee_id?: string | null
          pos_employee_name?: string | null
          price?: number | null
          record_number?: string | null
          report_group_id?: string | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          business_date?: string
          created_at?: string
          discount_amount?: number
          feed_fetched_at?: string | null
          focus_check_id?: string
          id?: string
          is_modifier?: boolean
          item_code?: string | null
          item_key?: string
          name?: string | null
          parent_key?: string | null
          pos_employee_id?: string | null
          pos_employee_name?: string | null
          price?: number | null
          record_number?: string | null
          report_group_id?: string | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "focus_order_items_order_fk"
            columns: ["restaurant_id", "business_date", "focus_check_id"]
            isOneToOne: false
            referencedRelation: "focus_orders"
            referencedColumns: [
              "restaurant_id",
              "business_date",
              "focus_check_id",
            ]
          },
          {
            foreignKeyName: "focus_order_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_orders: {
        Row: {
          business_date: string
          check_status: string
          check_status_at: string | null
          closed_at_local: string | null
          created_at: string
          discount_total: number
          feed_fetched_at: string | null
          focus_check_id: string
          guests: number | null
          id: string
          is_voided: boolean
          opened_at_local: string | null
          order_type_id: string | null
          restaurant_id: string
          revenue_center_id: string | null
          station_opened_id: string | null
          tax_amount: number
          taxable_sales: number
          total: number
          updated_at: string
          voided_at: string | null
        }
        Insert: {
          business_date: string
          check_status?: string
          check_status_at?: string | null
          closed_at_local?: string | null
          created_at?: string
          discount_total?: number
          feed_fetched_at?: string | null
          focus_check_id: string
          guests?: number | null
          id?: string
          is_voided?: boolean
          opened_at_local?: string | null
          order_type_id?: string | null
          restaurant_id: string
          revenue_center_id?: string | null
          station_opened_id?: string | null
          tax_amount?: number
          taxable_sales?: number
          total?: number
          updated_at?: string
          voided_at?: string | null
        }
        Update: {
          business_date?: string
          check_status?: string
          check_status_at?: string | null
          closed_at_local?: string | null
          created_at?: string
          discount_total?: number
          feed_fetched_at?: string | null
          focus_check_id?: string
          guests?: number | null
          id?: string
          is_voided?: boolean
          opened_at_local?: string | null
          order_type_id?: string | null
          restaurant_id?: string
          revenue_center_id?: string | null
          station_opened_id?: string | null
          tax_amount?: number
          taxable_sales?: number
          total?: number
          updated_at?: string
          voided_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "focus_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_payments: {
        Row: {
          amount: number
          business_date: string
          card_last4: string | null
          created_at: string
          feed_fetched_at: string | null
          focus_check_id: string
          id: string
          name: string | null
          payment_id: string | null
          payment_key: string
          restaurant_id: string
          tip: number
          updated_at: string
        }
        Insert: {
          amount?: number
          business_date: string
          card_last4?: string | null
          created_at?: string
          feed_fetched_at?: string | null
          focus_check_id: string
          id?: string
          name?: string | null
          payment_id?: string | null
          payment_key: string
          restaurant_id: string
          tip?: number
          updated_at?: string
        }
        Update: {
          amount?: number
          business_date?: string
          card_last4?: string | null
          created_at?: string
          feed_fetched_at?: string | null
          focus_check_id?: string
          id?: string
          name?: string | null
          payment_id?: string | null
          payment_key?: string
          restaurant_id?: string
          tip?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "focus_payments_order_fk"
            columns: ["restaurant_id", "business_date", "focus_check_id"]
            isOneToOne: false
            referencedRelation: "focus_orders"
            referencedColumns: [
              "restaurant_id",
              "business_date",
              "focus_check_id",
            ]
          },
          {
            foreignKeyName: "focus_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_events: {
        Row: {
          actor_user_id: string | null
          alert_claimed_at: string | null
          alerted_at: string | null
          created_at: string
          details: Json
          event: string
          id: string
          integration: string
          reason: string | null
          reason_text: string | null
          restaurant_id: string
        }
        Insert: {
          actor_user_id?: string | null
          alert_claimed_at?: string | null
          alerted_at?: string | null
          created_at?: string
          details?: Json
          event: string
          id?: string
          integration: string
          reason?: string | null
          reason_text?: string | null
          restaurant_id: string
        }
        Update: {
          actor_user_id?: string | null
          alert_claimed_at?: string | null
          alerted_at?: string | null
          created_at?: string
          details?: Json
          event?: string
          id?: string
          integration?: string
          reason?: string | null
          reason_text?: string | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "integration_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_locations: {
        Row: {
          created_at: string
          id: string
          name: string
          restaurant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          restaurant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_locations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_reconciliations: {
        Row: {
          created_at: string
          id: string
          items_with_variance: number | null
          notes: string | null
          performed_by: string
          reconciliation_date: string
          restaurant_id: string
          started_at: string
          status: string
          submitted_at: string | null
          total_items_counted: number | null
          total_shrinkage_value: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          items_with_variance?: number | null
          notes?: string | null
          performed_by: string
          reconciliation_date?: string
          restaurant_id: string
          started_at?: string
          status?: string
          submitted_at?: string | null
          total_items_counted?: number | null
          total_shrinkage_value?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          items_with_variance?: number | null
          notes?: string | null
          performed_by?: string
          reconciliation_date?: string
          restaurant_id?: string
          started_at?: string
          status?: string
          submitted_at?: string | null
          total_items_counted?: number | null
          total_shrinkage_value?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_reconciliations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_transactions: {
        Row: {
          created_at: string
          expiry_date: string | null
          id: string
          location: string | null
          lot_number: string | null
          performed_by: string | null
          product_id: string
          quantity: number
          reason: string | null
          reference_id: string | null
          restaurant_id: string
          supplier_id: string | null
          total_cost: number | null
          transaction_date: string | null
          transaction_type: string
          unit_cost: number | null
        }
        Insert: {
          created_at?: string
          expiry_date?: string | null
          id?: string
          location?: string | null
          lot_number?: string | null
          performed_by?: string | null
          product_id: string
          quantity: number
          reason?: string | null
          reference_id?: string | null
          restaurant_id: string
          supplier_id?: string | null
          total_cost?: number | null
          transaction_date?: string | null
          transaction_type: string
          unit_cost?: number | null
        }
        Update: {
          created_at?: string
          expiry_date?: string | null
          id?: string
          location?: string | null
          lot_number?: string | null
          performed_by?: string | null
          product_id?: string
          quantity?: number
          reason?: string | null
          reference_id?: string | null
          restaurant_id?: string
          supplier_id?: string | null
          total_cost?: number | null
          transaction_date?: string | null
          transaction_type?: string
          unit_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_transactions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_transactions_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          email: string
          employee_id: string | null
          expires_at: string
          hashed_token: string | null
          id: string
          invited_by: string
          restaurant_id: string
          role: string
          role_id: string | null
          status: string
          token: string
          updated_at: string
        }
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email: string
          employee_id?: string | null
          expires_at?: string
          hashed_token?: string | null
          id?: string
          invited_by: string
          restaurant_id: string
          role?: string
          role_id?: string | null
          status?: string
          token: string
          updated_at?: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email?: string
          employee_id?: string | null
          expires_at?: string
          hashed_token?: string | null
          id?: string
          invited_by?: string
          restaurant_id?: string
          role?: string
          role_id?: string | null
          status?: string
          token?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_line_items: {
        Row: {
          amount: number
          created_at: string
          description: string
          id: string
          invoice_id: string
          metadata: Json | null
          quantity: number
          stripe_invoice_item_id: string | null
          tax_behavior: string | null
          tax_rate: number | null
          unit_amount: number
          updated_at: string
        }
        Insert: {
          amount: number
          created_at?: string
          description: string
          id?: string
          invoice_id: string
          metadata?: Json | null
          quantity?: number
          stripe_invoice_item_id?: string | null
          tax_behavior?: string | null
          tax_rate?: number | null
          unit_amount: number
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          description?: string
          id?: string
          invoice_id?: string
          metadata?: Json | null
          quantity?: number
          stripe_invoice_item_id?: string | null
          tax_behavior?: string | null
          tax_rate?: number | null
          unit_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_line_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_payments: {
        Row: {
          amount: number
          created_at: string
          currency: string
          failure_message: string | null
          id: string
          invoice_id: string
          payment_method_type: string | null
          status: string
          stripe_charge_id: string | null
          stripe_payment_intent_id: string | null
          updated_at: string
        }
        Insert: {
          amount: number
          created_at?: string
          currency?: string
          failure_message?: string | null
          id?: string
          invoice_id: string
          payment_method_type?: string | null
          status: string
          stripe_charge_id?: string | null
          stripe_payment_intent_id?: string | null
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          failure_message?: string | null
          id?: string
          invoice_id?: string
          payment_method_type?: string | null
          status?: string
          stripe_charge_id?: string | null
          stripe_payment_intent_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_payments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          amount_due: number
          amount_paid: number
          amount_remaining: number
          application_fee_amount: number | null
          created_at: string
          created_by: string | null
          currency: string
          customer_id: string
          description: string | null
          due_date: string | null
          footer: string | null
          hosted_invoice_url: string | null
          id: string
          invoice_date: string
          invoice_number: string | null
          invoice_pdf_url: string | null
          memo: string | null
          paid_at: string | null
          pass_fees_to_customer: boolean
          restaurant_id: string
          status: string
          stripe_fee_amount: number | null
          stripe_fee_description: string | null
          stripe_invoice_id: string | null
          subtotal: number
          tax: number
          total: number
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          amount_due?: number
          amount_paid?: number
          amount_remaining?: number
          application_fee_amount?: number | null
          created_at?: string
          created_by?: string | null
          currency?: string
          customer_id: string
          description?: string | null
          due_date?: string | null
          footer?: string | null
          hosted_invoice_url?: string | null
          id?: string
          invoice_date?: string
          invoice_number?: string | null
          invoice_pdf_url?: string | null
          memo?: string | null
          paid_at?: string | null
          pass_fees_to_customer?: boolean
          restaurant_id: string
          status?: string
          stripe_fee_amount?: number | null
          stripe_fee_description?: string | null
          stripe_invoice_id?: string | null
          subtotal?: number
          tax?: number
          total?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          amount_due?: number
          amount_paid?: number
          amount_remaining?: number
          application_fee_amount?: number | null
          created_at?: string
          created_by?: string | null
          currency?: string
          customer_id?: string
          description?: string | null
          due_date?: string | null
          footer?: string | null
          hosted_invoice_url?: string | null
          id?: string
          invoice_date?: string
          invoice_number?: string | null
          invoice_pdf_url?: string | null
          memo?: string | null
          paid_at?: string | null
          pass_fees_to_customer?: boolean
          restaurant_id?: string
          status?: string
          stripe_fee_amount?: number | null
          stripe_fee_description?: string | null
          stripe_invoice_id?: string | null
          subtotal?: number
          tax?: number
          total?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoices_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      journal_entries: {
        Row: {
          created_at: string
          created_by: string | null
          description: string
          entry_date: string
          entry_kind: string
          entry_number: string
          entry_source: string
          id: string
          is_balanced: boolean | null
          reference_id: string | null
          reference_key: string
          reference_type: string | null
          restaurant_id: string
          reversed_by_entry_id: string | null
          reverses_entry_id: string | null
          total_credit: number
          total_debit: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description: string
          entry_date: string
          entry_kind?: string
          entry_number: string
          entry_source?: string
          id?: string
          is_balanced?: boolean | null
          reference_id?: string | null
          reference_key?: string
          reference_type?: string | null
          restaurant_id: string
          reversed_by_entry_id?: string | null
          reverses_entry_id?: string | null
          total_credit?: number
          total_debit?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string
          entry_date?: string
          entry_kind?: string
          entry_number?: string
          entry_source?: string
          id?: string
          is_balanced?: boolean | null
          reference_id?: string | null
          reference_key?: string
          reference_type?: string | null
          restaurant_id?: string
          reversed_by_entry_id?: string | null
          reverses_entry_id?: string | null
          total_credit?: number
          total_debit?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "journal_entries_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_entry_id_fkey"
            columns: ["reversed_by_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_entry_id_fkey"
            columns: ["reversed_by_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_entry_id_fkey"
            columns: ["reversed_by_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_entry_id_fkey"
            columns: ["reversed_by_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reverses_entry_id_fkey"
            columns: ["reverses_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reverses_entry_id_fkey"
            columns: ["reverses_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reverses_entry_id_fkey"
            columns: ["reverses_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "journal_entries_reverses_entry_id_fkey"
            columns: ["reverses_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      journal_entry_lines: {
        Row: {
          account_id: string
          created_at: string
          credit_amount: number
          debit_amount: number
          description: string | null
          id: string
          journal_entry_id: string
          segment_id: string | null
        }
        Insert: {
          account_id: string
          created_at?: string
          credit_amount?: number
          debit_amount?: number
          description?: string | null
          id?: string
          journal_entry_id: string
          segment_id?: string | null
        }
        Update: {
          account_id?: string
          created_at?: string
          credit_amount?: number
          debit_amount?: number
          description?: string | null
          id?: string
          journal_entry_id?: string
          segment_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "journal_entry_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id"]
          },
        ]
      }
      kiosk_service_accounts: {
        Row: {
          created_at: string
          created_by: string | null
          email: string
          id: string
          restaurant_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          email: string
          id?: string
          restaurant_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          email?: string
          id?: string
          restaurant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kiosk_service_accounts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      ledger_account_roles: {
        Row: {
          account_id: string
          qualifier: string
          restaurant_id: string
          role: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          account_id: string
          qualifier?: string
          restaurant_id: string
          role: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          qualifier?: string
          restaurant_id?: string
          role?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ledger_account_roles_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "ledger_account_roles_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      ledger_export_layouts: {
        Row: {
          created_at: string
          definition: Json
          id: string
          name: string
          restaurant_id: string
          segment_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          definition: Json
          id?: string
          name: string
          restaurant_id: string
          segment_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          definition?: Json
          id?: string
          name?: string
          restaurant_id?: string
          segment_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_export_layouts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_export_layouts_segment_id_restaurant_id_fkey"
            columns: ["segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      ledger_history: {
        Row: {
          actor_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string
          event_type: string
          id: number
          new_values: Json | null
          old_values: Json | null
          reason: string | null
          restaurant_id: string
          source: string
        }
        Insert: {
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          event_type: string
          id?: never
          new_values?: Json | null
          old_values?: Json | null
          reason?: string | null
          restaurant_id: string
          source?: string
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          event_type?: string
          id?: never
          new_values?: Json | null
          old_values?: Json | null
          reason?: string | null
          restaurant_id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_history_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      ledger_occurrences: {
        Row: {
          created_at: string
          description: string
          entry_date: string
          id: string
          journal_entry_id: string | null
          lines: Json
          reason: string | null
          reference_id: string
          reference_key: string
          reference_type: string
          restaurant_id: string
          source: string
          status: string
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          description: string
          entry_date: string
          id?: string
          journal_entry_id?: string | null
          lines: Json
          reason?: string | null
          reference_id: string
          reference_key: string
          reference_type: string
          restaurant_id: string
          source?: string
          status?: string
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          description?: string
          entry_date?: string
          id?: string
          journal_entry_id?: string | null
          lines?: Json
          reason?: string | null
          reference_id?: string
          reference_key?: string
          reference_type?: string
          restaurant_id?: string
          source?: string
          status?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "ledger_occurrences_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "ledger_occurrences_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "ledger_occurrences_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "ledger_occurrences_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_occurrences_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      ledger_segment_bank_sources: {
        Row: {
          connected_bank_id: string | null
          id: string
          money_in_only: boolean
          payee: string | null
          restaurant_id: string
          segment_id: string | null
          updated_at: string
        }
        Insert: {
          connected_bank_id?: string | null
          id?: string
          money_in_only?: boolean
          payee?: string | null
          restaurant_id: string
          segment_id?: string | null
          updated_at?: string
        }
        Update: {
          connected_bank_id?: string | null
          id?: string
          money_in_only?: boolean
          payee?: string | null
          restaurant_id?: string
          segment_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_segment_bank_sources_connected_bank_id_restaurant_i_fkey"
            columns: ["connected_bank_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "connected_banks"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "ledger_segment_bank_sources_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_segment_bank_sources_segment_id_restaurant_id_fkey"
            columns: ["segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      ledger_segment_choices: {
        Row: {
          account_id: string | null
          id: string
          restaurant_id: string
          segment_id: string | null
          transaction_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          account_id?: string | null
          id?: string
          restaurant_id: string
          segment_id?: string | null
          transaction_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          account_id?: string | null
          id?: string
          restaurant_id?: string
          segment_id?: string | null
          transaction_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ledger_segment_choices_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "ledger_segment_choices_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_segment_choices_segment_id_restaurant_id_fkey"
            columns: ["segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "ledger_segment_choices_transaction_id_restaurant_id_fkey"
            columns: ["transaction_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      ledger_segment_items: {
        Row: {
          id: string
          match_type: string
          match_value: string
          pos_system: string
          restaurant_id: string
          segment_id: string | null
          updated_at: string
        }
        Insert: {
          id?: string
          match_type: string
          match_value: string
          pos_system?: string
          restaurant_id: string
          segment_id?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          match_type?: string
          match_value?: string
          pos_system?: string
          restaurant_id?: string
          segment_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_segment_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_segment_items_segment_id_restaurant_id_fkey"
            columns: ["segment_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "ledger_segments"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      ledger_segment_setup: {
        Row: {
          finished_at: string | null
          restaurant_id: string
          step: string
          updated_at: string
        }
        Insert: {
          finished_at?: string | null
          restaurant_id: string
          step: string
          updated_at?: string
        }
        Update: {
          finished_at?: string | null
          restaurant_id?: string
          step?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_segment_setup_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      ledger_segments: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          kind: string
          name: string
          restaurant_id: string
          sort_order: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          kind?: string
          name: string
          restaurant_id: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          kind?: string
          name?: string
          restaurant_id?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ledger_segments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_disbursements: {
        Row: {
          bank_transaction_id: string | null
          created_at: string
          description: string | null
          disbursement_date: string
          id: string
          journal_entry_id: string | null
          lines: Json
          loan_id: string
          principal_amount: number
          restaurant_id: string
        }
        Insert: {
          bank_transaction_id?: string | null
          created_at?: string
          description?: string | null
          disbursement_date: string
          id?: string
          journal_entry_id?: string | null
          lines: Json
          loan_id: string
          principal_amount: number
          restaurant_id: string
        }
        Update: {
          bank_transaction_id?: string | null
          created_at?: string
          description?: string | null
          disbursement_date?: string
          id?: string
          journal_entry_id?: string | null
          lines?: Json
          loan_id?: string
          principal_amount?: number
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loan_disbursements_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: true
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_payments: {
        Row: {
          amount: number
          bank_transaction_id: string | null
          created_at: string
          escrow: number
          fees: number
          id: string
          interest: number
          interest_months: number | null
          interest_through: string | null
          journal_entry_id: string | null
          loan_id: string
          parts: Json
          payment_date: string
          principal: number
          restaurant_id: string
          split_source: string
          statement_balance: number | null
          suggested_interest: number | null
        }
        Insert: {
          amount: number
          bank_transaction_id?: string | null
          created_at?: string
          escrow?: number
          fees?: number
          id?: string
          interest: number
          interest_months?: number | null
          interest_through?: string | null
          journal_entry_id?: string | null
          loan_id: string
          parts?: Json
          payment_date: string
          principal: number
          restaurant_id: string
          split_source: string
          statement_balance?: number | null
          suggested_interest?: number | null
        }
        Update: {
          amount?: number
          bank_transaction_id?: string | null
          created_at?: string
          escrow?: number
          fees?: number
          id?: string
          interest?: number
          interest_months?: number | null
          interest_through?: string | null
          journal_entry_id?: string | null
          loan_id?: string
          parts?: Json
          payment_date?: string
          principal?: number
          restaurant_id?: string
          split_source?: string
          statement_balance?: number | null
          suggested_interest?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "loan_payments_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: true
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      loans: {
        Row: {
          annual_rate_pct: number
          bank_text: string | null
          created_at: string
          escrow_account_id: string | null
          fee_account_id: string | null
          id: string
          interest_account_id: string
          interest_method: string
          lender: string
          liability_account_id: string
          notes: string | null
          opening_date: string | null
          opening_principal: number
          payment_amount: number | null
          restaurant_id: string
          start_date: string
          status: string
          updated_at: string
        }
        Insert: {
          annual_rate_pct: number
          bank_text?: string | null
          created_at?: string
          escrow_account_id?: string | null
          fee_account_id?: string | null
          id?: string
          interest_account_id: string
          interest_method?: string
          lender: string
          liability_account_id: string
          notes?: string | null
          opening_date?: string | null
          opening_principal?: number
          payment_amount?: number | null
          restaurant_id: string
          start_date: string
          status?: string
          updated_at?: string
        }
        Update: {
          annual_rate_pct?: number
          bank_text?: string | null
          created_at?: string
          escrow_account_id?: string | null
          fee_account_id?: string | null
          id?: string
          interest_account_id?: string
          interest_method?: string
          lender?: string
          liability_account_id?: string
          notes?: string | null
          opening_date?: string | null
          opening_principal?: number
          payment_amount?: number | null
          restaurant_id?: string
          start_date?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "loans_escrow_account_id_restaurant_id_fkey"
            columns: ["escrow_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "loans_fee_account_id_restaurant_id_fkey"
            columns: ["fee_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "loans_interest_account_id_restaurant_id_fkey"
            columns: ["interest_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "loans_liability_account_id_restaurant_id_fkey"
            columns: ["liability_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "loans_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      manager_pins: {
        Row: {
          created_at: string
          id: string
          last_used_at: string | null
          manager_user_id: string
          min_length: number
          pin_hash: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          last_used_at?: string | null
          manager_user_id: string
          min_length?: number
          pin_hash: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          last_used_at?: string | null
          manager_user_id?: string
          min_length?: number
          pin_hash?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "manager_pins_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      monthly_entry_settings: {
        Row: {
          auto_from_month: string | null
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          auto_from_month?: string | null
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          auto_from_month?: string | null
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "monthly_entry_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_channel_settings: {
        Row: {
          created_at: string
          email_enabled: boolean
          id: string
          notification_type: string
          push_enabled: boolean
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          email_enabled?: boolean
          id?: string
          notification_type: string
          push_enabled?: boolean
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          email_enabled?: boolean
          id?: string
          notification_type?: string
          push_enabled?: boolean
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_channel_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_settings: {
        Row: {
          created_at: string | null
          id: string
          invoice_overdue_days: number | null
          notify_compensation_changed: boolean | null
          notify_employee_activated: boolean | null
          notify_employee_deactivated: boolean | null
          notify_employee_reactivated: boolean | null
          notify_invoice_created: boolean | null
          notify_invoice_overdue: boolean | null
          notify_invoice_paid: boolean | null
          notify_invoice_sent: boolean | null
          notify_manual_payment: boolean | null
          notify_missed_punch_out: boolean | null
          notify_payroll_finalized: boolean | null
          notify_pin_reset: boolean | null
          notify_production_run_completed: boolean | null
          notify_production_variance: boolean | null
          notify_shift_created: boolean | null
          notify_shift_deleted: boolean | null
          notify_shift_modified: boolean | null
          notify_shift_reminder: boolean | null
          notify_time_off_approved: boolean
          notify_time_off_rejected: boolean
          notify_time_off_request: boolean
          notify_timecard_edited: boolean | null
          notify_tip_dispute_resolved: boolean | null
          notify_tip_dispute_submitted: boolean | null
          notify_tip_split_approved: boolean | null
          notify_tip_split_created: boolean | null
          production_variance_threshold: number | null
          restaurant_id: string
          shift_reminder_hours: number | null
          time_off_notify_employee: boolean
          time_off_notify_managers: boolean
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          id?: string
          invoice_overdue_days?: number | null
          notify_compensation_changed?: boolean | null
          notify_employee_activated?: boolean | null
          notify_employee_deactivated?: boolean | null
          notify_employee_reactivated?: boolean | null
          notify_invoice_created?: boolean | null
          notify_invoice_overdue?: boolean | null
          notify_invoice_paid?: boolean | null
          notify_invoice_sent?: boolean | null
          notify_manual_payment?: boolean | null
          notify_missed_punch_out?: boolean | null
          notify_payroll_finalized?: boolean | null
          notify_pin_reset?: boolean | null
          notify_production_run_completed?: boolean | null
          notify_production_variance?: boolean | null
          notify_shift_created?: boolean | null
          notify_shift_deleted?: boolean | null
          notify_shift_modified?: boolean | null
          notify_shift_reminder?: boolean | null
          notify_time_off_approved?: boolean
          notify_time_off_rejected?: boolean
          notify_time_off_request?: boolean
          notify_timecard_edited?: boolean | null
          notify_tip_dispute_resolved?: boolean | null
          notify_tip_dispute_submitted?: boolean | null
          notify_tip_split_approved?: boolean | null
          notify_tip_split_created?: boolean | null
          production_variance_threshold?: number | null
          restaurant_id: string
          shift_reminder_hours?: number | null
          time_off_notify_employee?: boolean
          time_off_notify_managers?: boolean
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          id?: string
          invoice_overdue_days?: number | null
          notify_compensation_changed?: boolean | null
          notify_employee_activated?: boolean | null
          notify_employee_deactivated?: boolean | null
          notify_employee_reactivated?: boolean | null
          notify_invoice_created?: boolean | null
          notify_invoice_overdue?: boolean | null
          notify_invoice_paid?: boolean | null
          notify_invoice_sent?: boolean | null
          notify_manual_payment?: boolean | null
          notify_missed_punch_out?: boolean | null
          notify_payroll_finalized?: boolean | null
          notify_pin_reset?: boolean | null
          notify_production_run_completed?: boolean | null
          notify_production_variance?: boolean | null
          notify_shift_created?: boolean | null
          notify_shift_deleted?: boolean | null
          notify_shift_modified?: boolean | null
          notify_shift_reminder?: boolean | null
          notify_time_off_approved?: boolean
          notify_time_off_rejected?: boolean
          notify_time_off_request?: boolean
          notify_timecard_edited?: boolean | null
          notify_tip_dispute_resolved?: boolean | null
          notify_tip_dispute_submitted?: boolean | null
          notify_tip_split_approved?: boolean | null
          notify_tip_split_created?: boolean | null
          production_variance_threshold?: number | null
          restaurant_id?: string
          shift_reminder_hours?: number | null
          time_off_notify_employee?: boolean
          time_off_notify_managers?: boolean
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notification_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      open_shift_claims: {
        Row: {
          claimed_by_employee_id: string
          created_at: string
          id: string
          restaurant_id: string
          resulting_shift_id: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          reviewer_note: string | null
          shift_date: string
          shift_template_id: string
          status: string
          updated_at: string
        }
        Insert: {
          claimed_by_employee_id: string
          created_at?: string
          id?: string
          restaurant_id: string
          resulting_shift_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_note?: string | null
          shift_date: string
          shift_template_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          claimed_by_employee_id?: string
          created_at?: string
          id?: string
          restaurant_id?: string
          resulting_shift_id?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewer_note?: string | null
          shift_date?: string
          shift_template_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "open_shift_claims_claimed_by_employee_id_fkey"
            columns: ["claimed_by_employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_claimed_by_employee_id_fkey"
            columns: ["claimed_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_claimed_by_employee_id_fkey"
            columns: ["claimed_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_claimed_by_employee_id_fkey"
            columns: ["claimed_by_employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_resulting_shift_id_fkey"
            columns: ["resulting_shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "open_shift_claims_shift_template_id_fkey"
            columns: ["shift_template_id"]
            isOneToOne: false
            referencedRelation: "shift_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      overtime_adjustments: {
        Row: {
          adjusted_by: string
          adjustment_type: string
          created_at: string
          employee_id: string
          hours: number
          id: string
          punch_date: string
          reason: string | null
          restaurant_id: string
        }
        Insert: {
          adjusted_by: string
          adjustment_type: string
          created_at?: string
          employee_id: string
          hours: number
          id?: string
          punch_date: string
          reason?: string | null
          restaurant_id: string
        }
        Update: {
          adjusted_by?: string
          adjustment_type?: string
          created_at?: string
          employee_id?: string
          hours?: number
          id?: string
          punch_date?: string
          reason?: string | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "overtime_adjustments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overtime_adjustments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overtime_adjustments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overtime_adjustments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "overtime_adjustments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      overtime_rules: {
        Row: {
          created_at: string
          daily_double_multiplier: number
          daily_double_threshold_hours: number | null
          daily_ot_multiplier: number
          daily_threshold_hours: number | null
          exclude_tips_from_ot_rate: boolean
          id: string
          restaurant_id: string
          updated_at: string
          weekly_ot_multiplier: number
          weekly_threshold_hours: number
        }
        Insert: {
          created_at?: string
          daily_double_multiplier?: number
          daily_double_threshold_hours?: number | null
          daily_ot_multiplier?: number
          daily_threshold_hours?: number | null
          exclude_tips_from_ot_rate?: boolean
          id?: string
          restaurant_id: string
          updated_at?: string
          weekly_ot_multiplier?: number
          weekly_threshold_hours?: number
        }
        Update: {
          created_at?: string
          daily_double_multiplier?: number
          daily_double_threshold_hours?: number | null
          daily_ot_multiplier?: number
          daily_threshold_hours?: number | null
          exclude_tips_from_ot_rate?: boolean
          id?: string
          restaurant_id?: string
          updated_at?: string
          weekly_ot_multiplier?: number
          weekly_threshold_hours?: number
        }
        Relationships: [
          {
            foreignKeyName: "overtime_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_accrual_reviews: {
        Row: {
          created_at: string
          created_by: string | null
          estimate: Json
          month: string
          nothing_owed: boolean
          restaurant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          estimate: Json
          month: string
          nothing_owed: boolean
          restaurant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          estimate?: Json
          month?: string
          nothing_owed?: boolean
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_accrual_reviews_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_bank_matches: {
        Row: {
          account_id: string
          amount: number
          bank_transaction_id: string
          created_at: string
          created_by: string | null
          kind: string
          payroll_import_id: string
          restaurant_id: string
        }
        Insert: {
          account_id: string
          amount: number
          bank_transaction_id: string
          created_at?: string
          created_by?: string | null
          kind: string
          payroll_import_id: string
          restaurant_id: string
        }
        Update: {
          account_id?: string
          amount?: number
          bank_transaction_id?: string
          created_at?: string
          created_by?: string | null
          kind?: string
          payroll_import_id?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_bank_matches_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_payroll_import_id_fkey"
            columns: ["payroll_import_id"]
            isOneToOne: false
            referencedRelation: "payroll_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_departments: {
        Row: {
          is_private: boolean
          name: string
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          is_private?: boolean
          name: string
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          is_private?: boolean
          name?: string
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payroll_departments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_imports: {
        Row: {
          check_date: string
          copy_number: number
          created_at: string
          created_by: string | null
          deductions: number
          deductions_account_id: string | null
          departments: Json
          id: string
          journal_entry_id: string | null
          net_pay: number
          net_pay_account_id: string | null
          paper_checks: number
          period_end: string
          period_start: string
          provider: string
          provider_key: string
          provider_name: string | null
          restaurant_id: string
          revision: number
          run_type: string
          source_payroll_id: string | null
          status: string
          taxes: number
          taxes_account_id: string | null
          totals: Json
          updated_at: string
        }
        Insert: {
          check_date: string
          copy_number?: number
          created_at?: string
          created_by?: string | null
          deductions: number
          deductions_account_id?: string | null
          departments?: Json
          id?: string
          journal_entry_id?: string | null
          net_pay: number
          net_pay_account_id?: string | null
          paper_checks: number
          period_end: string
          period_start: string
          provider: string
          provider_key?: never
          provider_name?: string | null
          restaurant_id: string
          revision?: number
          run_type: string
          source_payroll_id?: string | null
          status?: string
          taxes: number
          taxes_account_id?: string | null
          totals: Json
          updated_at?: string
        }
        Update: {
          check_date?: string
          copy_number?: number
          created_at?: string
          created_by?: string | null
          deductions?: number
          deductions_account_id?: string | null
          departments?: Json
          id?: string
          journal_entry_id?: string | null
          net_pay?: number
          net_pay_account_id?: string | null
          paper_checks?: number
          period_end?: string
          period_start?: string
          provider?: string
          provider_key?: never
          provider_name?: string | null
          restaurant_id?: string
          revision?: number
          run_type?: string
          source_payroll_id?: string | null
          status?: string
          taxes?: number
          taxes_account_id?: string | null
          totals?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_imports_deductions_account_id_restaurant_id_fkey"
            columns: ["deductions_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "payroll_imports_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "payroll_imports_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "payroll_imports_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "payroll_imports_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_imports_net_pay_account_id_restaurant_id_fkey"
            columns: ["net_pay_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "payroll_imports_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_imports_taxes_account_id_restaurant_id_fkey"
            columns: ["taxes_account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      pending_outflows: {
        Row: {
          amount: number
          auto_link_suppressed_at: string | null
          auto_linked_at: string | null
          category_id: string | null
          check_bank_account_id: string | null
          cleared_at: string | null
          created_at: string
          due_date: string | null
          id: string
          issue_date: string
          linked_bank_transaction_id: string | null
          notes: string | null
          payment_method: string
          reference_number: string | null
          restaurant_id: string
          status: string
          updated_at: string
          vendor_name: string
          voided_at: string | null
          voided_reason: string | null
        }
        Insert: {
          amount: number
          auto_link_suppressed_at?: string | null
          auto_linked_at?: string | null
          category_id?: string | null
          check_bank_account_id?: string | null
          cleared_at?: string | null
          created_at?: string
          due_date?: string | null
          id?: string
          issue_date: string
          linked_bank_transaction_id?: string | null
          notes?: string | null
          payment_method: string
          reference_number?: string | null
          restaurant_id: string
          status?: string
          updated_at?: string
          vendor_name: string
          voided_at?: string | null
          voided_reason?: string | null
        }
        Update: {
          amount?: number
          auto_link_suppressed_at?: string | null
          auto_linked_at?: string | null
          category_id?: string | null
          check_bank_account_id?: string | null
          cleared_at?: string | null
          created_at?: string
          due_date?: string | null
          id?: string
          issue_date?: string
          linked_bank_transaction_id?: string | null
          notes?: string | null
          payment_method?: string
          reference_number?: string | null
          restaurant_id?: string
          status?: string
          updated_at?: string
          vendor_name?: string
          voided_at?: string | null
          voided_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pending_outflows_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pending_outflows_check_bank_account_id_fkey"
            columns: ["check_bank_account_id"]
            isOneToOne: false
            referencedRelation: "check_bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pending_outflows_linked_bank_transaction_id_fkey"
            columns: ["linked_bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pending_outflows_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      po_number_counters: {
        Row: {
          counter: number
          created_at: string
          restaurant_id: string
          updated_at: string
          year: number
        }
        Insert: {
          counter?: number
          created_at?: string
          restaurant_id: string
          updated_at?: string
          year: number
        }
        Update: {
          counter?: number
          created_at?: string
          restaurant_id?: string
          updated_at?: string
          year?: number
        }
        Relationships: []
      }
      pos_employee_links: {
        Row: {
          created_at: string
          created_by: string | null
          earns_commission: boolean
          effective_from: string
          employee_id: string | null
          id: string
          pos_employee_id: string
          pos_employee_name: string | null
          pos_system: string
          restaurant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          earns_commission?: boolean
          effective_from: string
          employee_id?: string | null
          id?: string
          pos_employee_id: string
          pos_employee_name?: string | null
          pos_system: string
          restaurant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          earns_commission?: boolean
          effective_from?: string
          employee_id?: string | null
          id?: string
          pos_employee_id?: string
          pos_employee_name?: string | null
          pos_system?: string
          restaurant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_employee_links_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_employee_links_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_employee_links_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_employee_links_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_employee_links_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_sales: {
        Row: {
          created_at: string
          id: string
          pos_item_id: string | null
          pos_item_name: string
          quantity: number
          raw_data: Json | null
          restaurant_id: string
          sale_date: string
          sale_price: number | null
          sale_time: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          pos_item_id?: string | null
          pos_item_name: string
          quantity?: number
          raw_data?: Json | null
          restaurant_id: string
          sale_date: string
          sale_price?: number | null
          sale_time?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          pos_item_id?: string | null
          pos_item_name?: string
          quantity?: number
          raw_data?: Json | null
          restaurant_id?: string
          sale_date?: string
          sale_price?: number | null
          sale_time?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_sales_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_sales_day_changes: {
        Row: {
          created_at: string
          id: number
          pos_source: string
          restaurant_id: string
          sale_date: string
        }
        Insert: {
          created_at?: string
          id?: never
          pos_source: string
          restaurant_id: string
          sale_date: string
        }
        Update: {
          created_at?: string
          id?: never
          pos_source?: string
          restaurant_id?: string
          sale_date?: string
        }
        Relationships: []
      }
      pos_sales_days: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          approved_difference: number | null
          difference: number
          journal_entry_id: string | null
          last_attempt_at: string | null
          message: string | null
          our_total: number | null
          pos_source: string
          posted_lines: Json | null
          register_total: number | null
          restaurant_id: string
          sale_date: string
          setup_version: number | null
          status: string
          totals: Json
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          approved_difference?: number | null
          difference?: number
          journal_entry_id?: string | null
          last_attempt_at?: string | null
          message?: string | null
          our_total?: number | null
          pos_source: string
          posted_lines?: Json | null
          register_total?: number | null
          restaurant_id: string
          sale_date: string
          setup_version?: number | null
          status: string
          totals?: Json
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          approved_difference?: number | null
          difference?: number
          journal_entry_id?: string | null
          last_attempt_at?: string | null
          message?: string | null
          our_total?: number | null
          pos_source?: string
          posted_lines?: Json | null
          register_total?: number | null
          restaurant_id?: string
          sale_date?: string
          setup_version?: number | null
          status?: string
          totals?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_sales_days_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "pos_sales_days_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "pos_sales_days_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "pos_sales_days_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_sales_days_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_tender_kinds: {
        Row: {
          kind: string
          pos_source: string
          restaurant_id: string
          tender_name: string
          updated_at: string
        }
        Insert: {
          kind: string
          pos_source: string
          restaurant_id: string
          tender_name: string
          updated_at?: string
        }
        Update: {
          kind?: string
          pos_source?: string
          restaurant_id?: string
          tender_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_tender_kinds_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      prep_recipe_ingredients: {
        Row: {
          created_at: string
          id: string
          notes: string | null
          prep_recipe_id: string
          product_id: string
          quantity: number
          sort_order: number | null
          unit: Database["public"]["Enums"]["measurement_unit"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          notes?: string | null
          prep_recipe_id: string
          product_id: string
          quantity: number
          sort_order?: number | null
          unit: Database["public"]["Enums"]["measurement_unit"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          notes?: string | null
          prep_recipe_id?: string
          product_id?: string
          quantity?: number
          sort_order?: number | null
          unit?: Database["public"]["Enums"]["measurement_unit"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "prep_recipe_ingredients_prep_recipe_id_fkey"
            columns: ["prep_recipe_id"]
            isOneToOne: false
            referencedRelation: "prep_recipes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prep_recipe_ingredients_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      prep_recipe_procedure_steps: {
        Row: {
          created_at: string
          critical_point: boolean | null
          id: string
          instruction: string
          prep_recipe_id: string
          step_number: number
          timer_minutes: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          critical_point?: boolean | null
          id?: string
          instruction: string
          prep_recipe_id: string
          step_number: number
          timer_minutes?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          critical_point?: boolean | null
          id?: string
          instruction?: string
          prep_recipe_id?: string
          step_number?: number
          timer_minutes?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "prep_recipe_procedure_steps_prep_recipe_id_fkey"
            columns: ["prep_recipe_id"]
            isOneToOne: false
            referencedRelation: "prep_recipes"
            referencedColumns: ["id"]
          },
        ]
      }
      prep_recipes: {
        Row: {
          category: string | null
          created_at: string
          created_by: string | null
          default_yield: number
          default_yield_unit: Database["public"]["Enums"]["measurement_unit"]
          description: string | null
          equipment_notes: string | null
          id: string
          name: string
          output_product_id: string | null
          oven_temp: number | null
          oven_temp_unit: string | null
          prep_time_minutes: number | null
          recipe_id: string | null
          restaurant_id: string
          shelf_life_days: number | null
          storage_instructions: string | null
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          default_yield?: number
          default_yield_unit?: Database["public"]["Enums"]["measurement_unit"]
          description?: string | null
          equipment_notes?: string | null
          id?: string
          name: string
          output_product_id?: string | null
          oven_temp?: number | null
          oven_temp_unit?: string | null
          prep_time_minutes?: number | null
          recipe_id?: string | null
          restaurant_id: string
          shelf_life_days?: number | null
          storage_instructions?: string | null
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          default_yield?: number
          default_yield_unit?: Database["public"]["Enums"]["measurement_unit"]
          description?: string | null
          equipment_notes?: string | null
          id?: string
          name?: string
          output_product_id?: string | null
          oven_temp?: number | null
          oven_temp_unit?: string | null
          prep_time_minutes?: number | null
          recipe_id?: string | null
          restaurant_id?: string
          shelf_life_days?: number | null
          storage_instructions?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "prep_recipes_output_product_id_fkey"
            columns: ["output_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prep_recipes_recipe_id_fkey"
            columns: ["recipe_id"]
            isOneToOne: false
            referencedRelation: "recipes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "prep_recipes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      product_abbreviations: {
        Row: {
          abbreviation: string
          created_at: string | null
          full_term: string
          id: string
          restaurant_id: string
        }
        Insert: {
          abbreviation: string
          created_at?: string | null
          full_term: string
          id?: string
          restaurant_id: string
        }
        Update: {
          abbreviation?: string
          created_at?: string | null
          full_term?: string
          id?: string
          restaurant_id?: string
        }
        Relationships: []
      }
      product_suppliers: {
        Row: {
          average_unit_cost: number | null
          created_at: string | null
          id: string
          is_preferred: boolean | null
          last_purchase_date: string | null
          last_purchase_quantity: number | null
          last_unit_cost: number | null
          lead_time_days: number | null
          minimum_order_quantity: number | null
          notes: string | null
          product_id: string
          purchase_count: number | null
          restaurant_id: string
          supplier_id: string
          supplier_product_name: string | null
          supplier_sku: string | null
          updated_at: string | null
        }
        Insert: {
          average_unit_cost?: number | null
          created_at?: string | null
          id?: string
          is_preferred?: boolean | null
          last_purchase_date?: string | null
          last_purchase_quantity?: number | null
          last_unit_cost?: number | null
          lead_time_days?: number | null
          minimum_order_quantity?: number | null
          notes?: string | null
          product_id: string
          purchase_count?: number | null
          restaurant_id: string
          supplier_id: string
          supplier_product_name?: string | null
          supplier_sku?: string | null
          updated_at?: string | null
        }
        Update: {
          average_unit_cost?: number | null
          created_at?: string | null
          id?: string
          is_preferred?: boolean | null
          last_purchase_date?: string | null
          last_purchase_quantity?: number | null
          last_unit_cost?: number | null
          lead_time_days?: number | null
          minimum_order_quantity?: number | null
          notes?: string | null
          product_id?: string
          purchase_count?: number | null
          restaurant_id?: string
          supplier_id?: string
          supplier_product_name?: string | null
          supplier_sku?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_suppliers_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_suppliers_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_suppliers_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      production_run_ingredients: {
        Row: {
          actual_quantity: number | null
          created_at: string
          expected_quantity: number | null
          id: string
          product_id: string
          production_run_id: string
          total_cost_snapshot: number | null
          unit: Database["public"]["Enums"]["measurement_unit"] | null
          unit_cost_snapshot: number | null
          updated_at: string
          variance_percent: number | null
        }
        Insert: {
          actual_quantity?: number | null
          created_at?: string
          expected_quantity?: number | null
          id?: string
          product_id: string
          production_run_id: string
          total_cost_snapshot?: number | null
          unit?: Database["public"]["Enums"]["measurement_unit"] | null
          unit_cost_snapshot?: number | null
          updated_at?: string
          variance_percent?: number | null
        }
        Update: {
          actual_quantity?: number | null
          created_at?: string
          expected_quantity?: number | null
          id?: string
          product_id?: string
          production_run_id?: string
          total_cost_snapshot?: number | null
          unit?: Database["public"]["Enums"]["measurement_unit"] | null
          unit_cost_snapshot?: number | null
          updated_at?: string
          variance_percent?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "production_run_ingredients_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_run_ingredients_production_run_id_fkey"
            columns: ["production_run_id"]
            isOneToOne: false
            referencedRelation: "production_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      production_runs: {
        Row: {
          actual_total_cost: number | null
          actual_yield: number | null
          actual_yield_unit:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          completed_at: string | null
          cost_per_unit: number | null
          created_at: string
          created_by: string | null
          expected_total_cost: number | null
          id: string
          notes: string | null
          prep_recipe_id: string
          prepared_by: string | null
          restaurant_id: string
          scheduled_for: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["production_run_status"]
          target_yield: number | null
          target_yield_unit:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          updated_at: string
          variance_percent: number | null
        }
        Insert: {
          actual_total_cost?: number | null
          actual_yield?: number | null
          actual_yield_unit?:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          completed_at?: string | null
          cost_per_unit?: number | null
          created_at?: string
          created_by?: string | null
          expected_total_cost?: number | null
          id?: string
          notes?: string | null
          prep_recipe_id: string
          prepared_by?: string | null
          restaurant_id: string
          scheduled_for?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["production_run_status"]
          target_yield?: number | null
          target_yield_unit?:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          updated_at?: string
          variance_percent?: number | null
        }
        Update: {
          actual_total_cost?: number | null
          actual_yield?: number | null
          actual_yield_unit?:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          completed_at?: string | null
          cost_per_unit?: number | null
          created_at?: string
          created_by?: string | null
          expected_total_cost?: number | null
          id?: string
          notes?: string | null
          prep_recipe_id?: string
          prepared_by?: string | null
          restaurant_id?: string
          scheduled_for?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["production_run_status"]
          target_yield?: number | null
          target_yield_unit?:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          updated_at?: string
          variance_percent?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "production_runs_prep_recipe_id_fkey"
            columns: ["prep_recipe_id"]
            isOneToOne: false
            referencedRelation: "prep_recipes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_runs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          barcode_data: Json | null
          brand: string | null
          category: string | null
          conversion_factor: number | null
          cost_per_unit: number | null
          created_at: string
          current_stock: number | null
          description: string | null
          gtin: string | null
          id: string
          image_url: string | null
          name: string
          package_qty: number | null
          par_level_max: number | null
          par_level_min: number | null
          receipt_item_names: string[] | null
          reorder_point: number | null
          restaurant_id: string
          search_vector: unknown
          searchable_text: string | null
          shelf_life_days: number | null
          size_unit: string | null
          size_value: number | null
          sku: string
          supplier_id: string | null
          supplier_name: string | null
          supplier_sku: string | null
          uom_purchase: string | null
          uom_recipe: string | null
          updated_at: string
          waste_reason: string | null
          yield_pct: number
        }
        Insert: {
          barcode_data?: Json | null
          brand?: string | null
          category?: string | null
          conversion_factor?: number | null
          cost_per_unit?: number | null
          created_at?: string
          current_stock?: number | null
          description?: string | null
          gtin?: string | null
          id?: string
          image_url?: string | null
          name: string
          package_qty?: number | null
          par_level_max?: number | null
          par_level_min?: number | null
          receipt_item_names?: string[] | null
          reorder_point?: number | null
          restaurant_id: string
          search_vector?: unknown
          searchable_text?: string | null
          shelf_life_days?: number | null
          size_unit?: string | null
          size_value?: number | null
          sku: string
          supplier_id?: string | null
          supplier_name?: string | null
          supplier_sku?: string | null
          uom_purchase?: string | null
          uom_recipe?: string | null
          updated_at?: string
          waste_reason?: string | null
          yield_pct?: number
        }
        Update: {
          barcode_data?: Json | null
          brand?: string | null
          category?: string | null
          conversion_factor?: number | null
          cost_per_unit?: number | null
          created_at?: string
          current_stock?: number | null
          description?: string | null
          gtin?: string | null
          id?: string
          image_url?: string | null
          name?: string
          package_qty?: number | null
          par_level_max?: number | null
          par_level_min?: number | null
          receipt_item_names?: string[] | null
          reorder_point?: number | null
          restaurant_id?: string
          search_vector?: unknown
          searchable_text?: string | null
          shelf_life_days?: number | null
          size_unit?: string | null
          size_value?: number | null
          sku?: string
          supplier_id?: string | null
          supplier_name?: string | null
          supplier_sku?: string | null
          uom_purchase?: string | null
          uom_recipe?: string | null
          updated_at?: string
          waste_reason?: string | null
          yield_pct?: number
        }
        Relationships: [
          {
            foreignKeyName: "products_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          phone: string | null
          restaurant_name: string | null
          role: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          phone?: string | null
          restaurant_name?: string | null
          role?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          phone?: string | null
          restaurant_name?: string | null
          role?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      punch_reminders: {
        Row: {
          claimed_at: string
          due_at: string
          employee_id: string
          finished_at: string | null
          id: string
          kind: string
          mode: string
          outcome: string
          restaurant_id: string
          shift_id: string
        }
        Insert: {
          claimed_at?: string
          due_at: string
          employee_id: string
          finished_at?: string | null
          id?: string
          kind: string
          mode: string
          outcome?: string
          restaurant_id: string
          shift_id: string
        }
        Update: {
          claimed_at?: string
          due_at?: string
          employee_id?: string
          finished_at?: string | null
          id?: string
          kind?: string
          mode?: string
          outcome?: string
          restaurant_id?: string
          shift_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "punch_reminders_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "punch_reminders_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "punch_reminders_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "punch_reminders_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "punch_reminders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "punch_reminders_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_order_lines: {
        Row: {
          created_at: string
          id: string
          item_name: string
          line_total: number
          notes: string | null
          product_id: string
          purchase_order_id: string
          quantity: number
          received_quantity: number | null
          sku: string | null
          supplier_id: string | null
          unit_cost: number
          unit_label: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          item_name: string
          line_total?: number
          notes?: string | null
          product_id: string
          purchase_order_id: string
          quantity?: number
          received_quantity?: number | null
          sku?: string | null
          supplier_id?: string | null
          unit_cost?: number
          unit_label?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          item_name?: string
          line_total?: number
          notes?: string | null
          product_id?: string
          purchase_order_id?: string
          quantity?: number
          received_quantity?: number | null
          sku?: string | null
          supplier_id?: string | null
          unit_cost?: number
          unit_label?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_order_lines_purchase_order_id_fkey"
            columns: ["purchase_order_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_order_lines_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_orders: {
        Row: {
          budget: number | null
          closed_at: string | null
          created_at: string
          created_by: string | null
          id: string
          location_id: string | null
          notes: string | null
          po_number: string | null
          restaurant_id: string
          sent_at: string | null
          status: string
          supplier_id: string | null
          total: number
          updated_at: string
        }
        Insert: {
          budget?: number | null
          closed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          location_id?: string | null
          notes?: string | null
          po_number?: string | null
          restaurant_id: string
          sent_at?: string | null
          status?: string
          supplier_id?: string | null
          total?: number
          updated_at?: string
        }
        Update: {
          budget?: number | null
          closed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          location_id?: string | null
          notes?: string | null
          po_number?: string | null
          restaurant_id?: string
          sent_at?: string | null
          status?: string
          supplier_id?: string | null
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_orders_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_orders_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_log: {
        Row: {
          action_type: string
          created_at: string | null
          id: string
          ip_address: unknown
          user_id: string
        }
        Insert: {
          action_type: string
          created_at?: string | null
          id?: string
          ip_address?: unknown
          user_id: string
        }
        Update: {
          action_type?: string
          created_at?: string | null
          id?: string
          ip_address?: unknown
          user_id?: string
        }
        Relationships: []
      }
      receipt_imports: {
        Row: {
          created_at: string
          file_hash: string | null
          file_name: string | null
          file_size: number | null
          id: string
          imported_total: number | null
          pending_outflow_id: string | null
          processed_at: string | null
          processed_by: string | null
          purchase_date: string | null
          raw_file_url: string | null
          raw_ocr_data: Json | null
          restaurant_id: string
          status: string
          supplier_id: string | null
          total_amount: number | null
          updated_at: string
          vendor_name: string | null
        }
        Insert: {
          created_at?: string
          file_hash?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          imported_total?: number | null
          pending_outflow_id?: string | null
          processed_at?: string | null
          processed_by?: string | null
          purchase_date?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id: string
          status?: string
          supplier_id?: string | null
          total_amount?: number | null
          updated_at?: string
          vendor_name?: string | null
        }
        Update: {
          created_at?: string
          file_hash?: string | null
          file_name?: string | null
          file_size?: number | null
          id?: string
          imported_total?: number | null
          pending_outflow_id?: string | null
          processed_at?: string | null
          processed_by?: string | null
          purchase_date?: string | null
          raw_file_url?: string | null
          raw_ocr_data?: Json | null
          restaurant_id?: string
          status?: string
          supplier_id?: string | null
          total_amount?: number | null
          updated_at?: string
          vendor_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "receipt_imports_pending_outflow_id_fkey"
            columns: ["pending_outflow_id"]
            isOneToOne: false
            referencedRelation: "pending_outflows"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_imports_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      receipt_line_items: {
        Row: {
          confidence_score: number | null
          created_at: string
          id: string
          line_sequence: number | null
          mapping_status: string
          matched_product_id: string | null
          pack_quantity: number | null
          package_type: string | null
          parsed_name: string | null
          parsed_price: number | null
          parsed_quantity: number | null
          parsed_sku: string | null
          parsed_unit: string | null
          raw_text: string
          receipt_id: string
          size_unit: string | null
          size_value: number | null
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          confidence_score?: number | null
          created_at?: string
          id?: string
          line_sequence?: number | null
          mapping_status?: string
          matched_product_id?: string | null
          pack_quantity?: number | null
          package_type?: string | null
          parsed_name?: string | null
          parsed_price?: number | null
          parsed_quantity?: number | null
          parsed_sku?: string | null
          parsed_unit?: string | null
          raw_text: string
          receipt_id: string
          size_unit?: string | null
          size_value?: number | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          confidence_score?: number | null
          created_at?: string
          id?: string
          line_sequence?: number | null
          mapping_status?: string
          matched_product_id?: string | null
          pack_quantity?: number | null
          package_type?: string | null
          parsed_name?: string | null
          parsed_price?: number | null
          parsed_quantity?: number | null
          parsed_sku?: string | null
          parsed_unit?: string | null
          raw_text?: string
          receipt_id?: string
          size_unit?: string | null
          size_value?: number | null
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipt_line_items_matched_product_id_fkey"
            columns: ["matched_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "receipt_line_items_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "receipt_imports"
            referencedColumns: ["id"]
          },
        ]
      }
      recipe_ingredients: {
        Row: {
          created_at: string
          id: string
          notes: string | null
          product_id: string
          quantity: number
          recipe_id: string
          unit: Database["public"]["Enums"]["measurement_unit"]
          updated_at: string
          yield_pct_override: number | null
        }
        Insert: {
          created_at?: string
          id?: string
          notes?: string | null
          product_id: string
          quantity: number
          recipe_id: string
          unit: Database["public"]["Enums"]["measurement_unit"]
          updated_at?: string
          yield_pct_override?: number | null
        }
        Update: {
          created_at?: string
          id?: string
          notes?: string | null
          product_id?: string
          quantity?: number
          recipe_id?: string
          unit?: Database["public"]["Enums"]["measurement_unit"]
          updated_at?: string
          yield_pct_override?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "recipe_ingredients_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recipe_ingredients_recipe_id_fkey"
            columns: ["recipe_id"]
            isOneToOne: false
            referencedRelation: "recipes"
            referencedColumns: ["id"]
          },
        ]
      }
      recipes: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          estimated_cost: number | null
          id: string
          is_active: boolean | null
          name: string
          pos_item_id: string | null
          pos_item_name: string | null
          restaurant_id: string
          serving_size: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          estimated_cost?: number | null
          id?: string
          is_active?: boolean | null
          name: string
          pos_item_id?: string | null
          pos_item_name?: string | null
          restaurant_id: string
          serving_size?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          estimated_cost?: number | null
          id?: string
          is_active?: boolean | null
          name?: string
          pos_item_id?: string | null
          pos_item_name?: string | null
          restaurant_id?: string
          serving_size?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recipes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      reconciliation_boundaries: {
        Row: {
          balance_start_date: string
          created_at: string
          id: string
          last_reconciled_at: string
          opening_balance: number
          opening_balance_journal_entry_id: string | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          balance_start_date: string
          created_at?: string
          id?: string
          last_reconciled_at?: string
          opening_balance?: number
          opening_balance_journal_entry_id?: string | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          balance_start_date?: string
          created_at?: string
          id?: string
          last_reconciled_at?: string
          opening_balance?: number
          opening_balance_journal_entry_id?: string | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reconciliation_boundaries_opening_balance_journal_entry_id_fkey"
            columns: ["opening_balance_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "reconciliation_boundaries_opening_balance_journal_entry_id_fkey"
            columns: ["opening_balance_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "reconciliation_boundaries_opening_balance_journal_entry_id_fkey"
            columns: ["opening_balance_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "reconciliation_boundaries_opening_balance_journal_entry_id_fkey"
            columns: ["opening_balance_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliation_boundaries_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      reconciliation_item_finds: {
        Row: {
          created_at: string
          found_at: string
          found_by: string | null
          id: string
          location: string | null
          notes: string | null
          quantity: number
          reconciliation_item_id: string
        }
        Insert: {
          created_at?: string
          found_at?: string
          found_by?: string | null
          id?: string
          location?: string | null
          notes?: string | null
          quantity: number
          reconciliation_item_id: string
        }
        Update: {
          created_at?: string
          found_at?: string
          found_by?: string | null
          id?: string
          location?: string | null
          notes?: string | null
          quantity?: number
          reconciliation_item_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reconciliation_item_finds_reconciliation_item_id_fkey"
            columns: ["reconciliation_item_id"]
            isOneToOne: false
            referencedRelation: "reconciliation_items"
            referencedColumns: ["id"]
          },
        ]
      }
      reconciliation_items: {
        Row: {
          actual_quantity: number | null
          counted_at: string | null
          created_at: string
          expected_quantity: number
          id: string
          notes: string | null
          product_id: string
          reconciliation_id: string
          unit_cost: number
          updated_at: string
          variance: number | null
          variance_value: number | null
        }
        Insert: {
          actual_quantity?: number | null
          counted_at?: string | null
          created_at?: string
          expected_quantity: number
          id?: string
          notes?: string | null
          product_id: string
          reconciliation_id: string
          unit_cost: number
          updated_at?: string
          variance?: number | null
          variance_value?: number | null
        }
        Update: {
          actual_quantity?: number | null
          counted_at?: string | null
          created_at?: string
          expected_quantity?: number
          id?: string
          notes?: string | null
          product_id?: string
          reconciliation_id?: string
          unit_cost?: number
          updated_at?: string
          variance?: number | null
          variance_value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "reconciliation_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliation_items_reconciliation_id_fkey"
            columns: ["reconciliation_id"]
            isOneToOne: false
            referencedRelation: "inventory_reconciliations"
            referencedColumns: ["id"]
          },
        ]
      }
      recurring_journal_entries: {
        Row: {
          auto_post: boolean
          created_at: string
          created_by: string | null
          end_date: string | null
          frequency: string
          id: string
          is_active: boolean
          lines: Json
          memo: string
          next_index: number
          restaurant_id: string
          start_date: string
          updated_at: string
        }
        Insert: {
          auto_post?: boolean
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          frequency: string
          id: string
          is_active?: boolean
          lines: Json
          memo: string
          next_index?: number
          restaurant_id: string
          start_date: string
          updated_at?: string
        }
        Update: {
          auto_post?: boolean
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          frequency?: string
          id?: string
          is_active?: boolean
          lines?: Json
          memo?: string
          next_index?: number
          restaurant_id?: string
          start_date?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_journal_entries_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_financial_settings: {
        Row: {
          cogs_calculation_method: string
          created_at: string
          id: string
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          cogs_calculation_method?: string
          created_at?: string
          id?: string
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          cogs_calculation_method?: string
          created_at?: string
          id?: string
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_financial_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_hour_exceptions: {
        Row: {
          close_time: string | null
          created_at: string
          created_by: string | null
          exception_date: string
          id: string
          kind: string
          label: string | null
          open_time: string | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          close_time?: string | null
          created_at?: string
          created_by?: string | null
          exception_date: string
          id?: string
          kind: string
          label?: string | null
          open_time?: string | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          close_time?: string | null
          created_at?: string
          created_by?: string | null
          exception_date?: string
          id?: string
          kind?: string
          label?: string | null
          open_time?: string | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_hour_exceptions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_inventory_settings: {
        Row: {
          created_at: string
          default_markup_multiplier: number
          id: string
          markup_by_category: Json | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          default_markup_multiplier?: number
          id?: string
          markup_by_category?: Json | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_markup_multiplier?: number
          id?: string
          markup_by_category?: Json | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_inventory_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_operating_costs: {
        Row: {
          averaging_months: number | null
          category: string
          cost_type: string
          created_at: string
          display_order: number | null
          entry_type: string
          id: string
          is_active: boolean | null
          is_auto_calculated: boolean | null
          manual_override: boolean | null
          monthly_value: number | null
          name: string
          percentage_value: number | null
          restaurant_id: string
          updated_at: string
        }
        Insert: {
          averaging_months?: number | null
          category: string
          cost_type: string
          created_at?: string
          display_order?: number | null
          entry_type?: string
          id?: string
          is_active?: boolean | null
          is_auto_calculated?: boolean | null
          manual_override?: boolean | null
          monthly_value?: number | null
          name: string
          percentage_value?: number | null
          restaurant_id: string
          updated_at?: string
        }
        Update: {
          averaging_months?: number | null
          category?: string
          cost_type?: string
          created_at?: string
          display_order?: number | null
          entry_type?: string
          id?: string
          is_active?: boolean | null
          is_auto_calculated?: boolean | null
          manual_override?: boolean | null
          monthly_value?: number | null
          name?: string
          percentage_value?: number | null
          restaurant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_operating_costs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurants: {
        Row: {
          address: string | null
          address_line1: string | null
          address_line2: string | null
          business_email: string | null
          capitalize_threshold_cents: number | null
          city: string | null
          country: string | null
          created_at: string
          cuisine_type: string | null
          ein: string | null
          entity_type: string | null
          geofence_enforcement: string
          geofence_radius_meters: number
          grandfathered_until: string | null
          id: string
          latitude: number | null
          legal_name: string | null
          longitude: number | null
          name: string
          phone: string | null
          state: string | null
          stripe_customer_id: string | null
          stripe_subscription_customer_id: string | null
          stripe_subscription_id: string | null
          subscription_cancel_at: string | null
          subscription_ends_at: string | null
          subscription_period: string
          subscription_status: string
          subscription_tier: string
          timezone: string | null
          trial_ends_at: string | null
          updated_at: string
          zip: string | null
        }
        Insert: {
          address?: string | null
          address_line1?: string | null
          address_line2?: string | null
          business_email?: string | null
          capitalize_threshold_cents?: number | null
          city?: string | null
          country?: string | null
          created_at?: string
          cuisine_type?: string | null
          ein?: string | null
          entity_type?: string | null
          geofence_enforcement?: string
          geofence_radius_meters?: number
          grandfathered_until?: string | null
          id?: string
          latitude?: number | null
          legal_name?: string | null
          longitude?: number | null
          name: string
          phone?: string | null
          state?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_customer_id?: string | null
          stripe_subscription_id?: string | null
          subscription_cancel_at?: string | null
          subscription_ends_at?: string | null
          subscription_period?: string
          subscription_status?: string
          subscription_tier?: string
          timezone?: string | null
          trial_ends_at?: string | null
          updated_at?: string
          zip?: string | null
        }
        Update: {
          address?: string | null
          address_line1?: string | null
          address_line2?: string | null
          business_email?: string | null
          capitalize_threshold_cents?: number | null
          city?: string | null
          country?: string | null
          created_at?: string
          cuisine_type?: string | null
          ein?: string | null
          entity_type?: string | null
          geofence_enforcement?: string
          geofence_radius_meters?: number
          grandfathered_until?: string | null
          id?: string
          latitude?: number | null
          legal_name?: string | null
          longitude?: number | null
          name?: string
          phone?: string | null
          state?: string | null
          stripe_customer_id?: string | null
          stripe_subscription_customer_id?: string | null
          stripe_subscription_id?: string | null
          subscription_cancel_at?: string | null
          subscription_ends_at?: string | null
          subscription_period?: string
          subscription_status?: string
          subscription_tier?: string
          timezone?: string | null
          trial_ends_at?: string | null
          updated_at?: string
          zip?: string | null
        }
        Relationships: []
      }
      revel_connections: {
        Row: {
          api_key_encrypted: string | null
          api_secret_encrypted: string | null
          connection_status: string
          consecutive_failures: number
          created_at: string
          establishment_id: string
          id: string
          initial_sync_done: boolean
          is_active: boolean
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          next_attempt_at: string | null
          restaurant_id: string
          revel_instance: string
          sync_cursor: string | null
          sync_interval_minutes: number
          sync_page: number | null
          updated_at: string
          webhook_active: boolean
        }
        Insert: {
          api_key_encrypted?: string | null
          api_secret_encrypted?: string | null
          connection_status?: string
          consecutive_failures?: number
          created_at?: string
          establishment_id?: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          next_attempt_at?: string | null
          restaurant_id: string
          revel_instance: string
          sync_cursor?: string | null
          sync_interval_minutes?: number
          sync_page?: number | null
          updated_at?: string
          webhook_active?: boolean
        }
        Update: {
          api_key_encrypted?: string | null
          api_secret_encrypted?: string | null
          connection_status?: string
          consecutive_failures?: number
          created_at?: string
          establishment_id?: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          next_attempt_at?: string | null
          restaurant_id?: string
          revel_instance?: string
          sync_cursor?: string | null
          sync_interval_minutes?: number
          sync_page?: number | null
          updated_at?: string
          webhook_active?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "revel_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      revel_order_items: {
        Row: {
          created_at: string
          discount_amount: number | null
          id: string
          is_voided: boolean
          item_name: string
          menu_category: string | null
          modifiers: Json | null
          quantity: number
          raw_json: Json | null
          restaurant_id: string
          revel_item_id: string
          revel_order_id: string
          revel_order_id_fk: string
          synced_at: string
          total_price: number | null
          unit_price: number | null
        }
        Insert: {
          created_at?: string
          discount_amount?: number | null
          id?: string
          is_voided?: boolean
          item_name: string
          menu_category?: string | null
          modifiers?: Json | null
          quantity?: number
          raw_json?: Json | null
          restaurant_id: string
          revel_item_id: string
          revel_order_id: string
          revel_order_id_fk: string
          synced_at?: string
          total_price?: number | null
          unit_price?: number | null
        }
        Update: {
          created_at?: string
          discount_amount?: number | null
          id?: string
          is_voided?: boolean
          item_name?: string
          menu_category?: string | null
          modifiers?: Json | null
          quantity?: number
          raw_json?: Json | null
          restaurant_id?: string
          revel_item_id?: string
          revel_order_id?: string
          revel_order_id_fk?: string
          synced_at?: string
          total_price?: number | null
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "revel_order_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "revel_order_items_revel_order_id_fk_fkey"
            columns: ["revel_order_id_fk"]
            isOneToOne: false
            referencedRelation: "revel_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      revel_orders: {
        Row: {
          created_at: string
          dining_option: string | null
          discount_amount: number | null
          establishment_id: string | null
          id: string
          order_date: string
          order_number: string | null
          order_time: string | null
          payment_status: string | null
          raw_json: Json | null
          restaurant_id: string
          revel_order_id: string
          service_charge_amount: number | null
          sold_at: string | null
          subtotal_amount: number | null
          synced_at: string
          tax_amount: number | null
          tip_amount: number | null
          total_amount: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          dining_option?: string | null
          discount_amount?: number | null
          establishment_id?: string | null
          id?: string
          order_date: string
          order_number?: string | null
          order_time?: string | null
          payment_status?: string | null
          raw_json?: Json | null
          restaurant_id: string
          revel_order_id: string
          service_charge_amount?: number | null
          sold_at?: string | null
          subtotal_amount?: number | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          total_amount?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          dining_option?: string | null
          discount_amount?: number | null
          establishment_id?: string | null
          id?: string
          order_date?: string
          order_number?: string | null
          order_time?: string | null
          payment_status?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          revel_order_id?: string
          service_charge_amount?: number | null
          sold_at?: string | null
          subtotal_amount?: number | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          total_amount?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "revel_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      revel_payments: {
        Row: {
          amount: number
          created_at: string
          id: string
          payment_date: string | null
          payment_status: string | null
          payment_type: string | null
          raw_json: Json | null
          restaurant_id: string
          revel_order_id: string
          revel_payment_id: string
          synced_at: string
          tip_amount: number | null
        }
        Insert: {
          amount: number
          created_at?: string
          id?: string
          payment_date?: string | null
          payment_status?: string | null
          payment_type?: string | null
          raw_json?: Json | null
          restaurant_id: string
          revel_order_id: string
          revel_payment_id: string
          synced_at?: string
          tip_amount?: number | null
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          payment_date?: string | null
          payment_status?: string | null
          payment_type?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          revel_order_id?: string
          revel_payment_id?: string
          synced_at?: string
          tip_amount?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "revel_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      revel_webhook_events: {
        Row: {
          event_id: string
          event_type: string
          id: string
          processed_at: string
          raw_json: Json | null
          restaurant_id: string
        }
        Insert: {
          event_id: string
          event_type: string
          id?: string
          processed_at?: string
          raw_json?: Json | null
          restaurant_id: string
        }
        Update: {
          event_id?: string
          event_type?: string
          id?: string
          processed_at?: string
          raw_json?: Json | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "revel_webhook_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      review_pages: {
        Row: {
          created_at: string
          created_by: string | null
          destination_url: string | null
          headline: string
          id: string
          is_active: boolean
          logo_path: string | null
          name: string
          promoter_threshold: number
          restaurant_id: string
          slug: string
          subheadline: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          destination_url?: string | null
          headline?: string
          id?: string
          is_active?: boolean
          logo_path?: string | null
          name: string
          promoter_threshold?: number
          restaurant_id: string
          slug: string
          subheadline?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          destination_url?: string | null
          headline?: string
          id?: string
          is_active?: boolean
          logo_path?: string | null
          name?: string
          promoter_threshold?: number
          restaurant_id?: string
          slug?: string
          subheadline?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_pages_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      review_response_contacts: {
        Row: {
          contact_email: string | null
          contact_name: string | null
          restaurant_id: string
          review_response_id: string
        }
        Insert: {
          contact_email?: string | null
          contact_name?: string | null
          restaurant_id: string
          review_response_id: string
        }
        Update: {
          contact_email?: string | null
          contact_name?: string | null
          restaurant_id?: string
          review_response_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_response_contacts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_response_contacts_review_response_id_fkey"
            columns: ["review_response_id"]
            isOneToOne: true
            referencedRelation: "review_responses"
            referencedColumns: ["id"]
          },
        ]
      }
      review_responses: {
        Row: {
          comment: string | null
          commented_at: string | null
          contact_consent: boolean
          id: string
          ip_hash: string | null
          rating: number
          restaurant_id: string
          review_page_id: string
          routed_to: string
          status: string
          submitted_at: string
        }
        Insert: {
          comment?: string | null
          commented_at?: string | null
          contact_consent?: boolean
          id?: string
          ip_hash?: string | null
          rating: number
          restaurant_id: string
          review_page_id: string
          routed_to: string
          status?: string
          submitted_at?: string
        }
        Update: {
          comment?: string | null
          commented_at?: string | null
          contact_consent?: boolean
          id?: string
          ip_hash?: string | null
          rating?: number
          restaurant_id?: string
          review_page_id?: string
          routed_to?: string
          status?: string
          submitted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_responses_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_responses_review_page_id_fkey"
            columns: ["review_page_id"]
            isOneToOne: false
            referencedRelation: "review_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      role_areas: {
        Row: {
          area_key: string
          level: string
          role_id: string
        }
        Insert: {
          area_key: string
          level: string
          role_id: string
        }
        Update: {
          area_key?: string
          level?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_areas_area_key_fkey"
            columns: ["area_key"]
            isOneToOne: false
            referencedRelation: "area_catalog"
            referencedColumns: ["area_key"]
          },
          {
            foreignKeyName: "role_areas_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      role_flags: {
        Row: {
          flag: string
          role_id: string
        }
        Insert: {
          flag: string
          role_id: string
        }
        Update: {
          flag?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_flags_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          builtin: boolean
          created_at: string
          description: string | null
          flavor: string
          id: string
          legacy_role: string | null
          name: string
          restaurant_id: string | null
        }
        Insert: {
          builtin?: boolean
          created_at?: string
          description?: string | null
          flavor: string
          id?: string
          legacy_role?: string | null
          name: string
          restaurant_id?: string | null
        }
        Update: {
          builtin?: boolean
          created_at?: string
          description?: string | null
          flavor?: string
          id?: string
          legacy_role?: string | null
          name?: string
          restaurant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "roles_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      rule_application_log: {
        Row: {
          applied_at: string
          category_id: string
          created_at: string
          error_message: string | null
          id: string
          pos_sale_id: string | null
          restaurant_id: string
          result: string
          rule_id: string
          transaction_id: string | null
        }
        Insert: {
          applied_at?: string
          category_id: string
          created_at?: string
          error_message?: string | null
          id?: string
          pos_sale_id?: string | null
          restaurant_id: string
          result: string
          rule_id: string
          transaction_id?: string | null
        }
        Update: {
          applied_at?: string
          category_id?: string
          created_at?: string
          error_message?: string | null
          id?: string
          pos_sale_id?: string | null
          restaurant_id?: string
          result?: string
          rule_id?: string
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "rule_application_log_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rule_application_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rule_application_log_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "categorization_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_goals: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          is_active: boolean
          item_names: string[]
          name: string
          period: string
          pos_system: string | null
          restaurant_id: string
          target_type: string
          target_value: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          item_names: string[]
          name: string
          period: string
          pos_system?: string | null
          restaurant_id: string
          target_type: string
          target_value: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          item_names?: string[]
          name?: string
          period?: string
          pos_system?: string | null
          restaurant_id?: string
          target_type?: string
          target_value?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_goals_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_posting_settings: {
        Row: {
          difference_limit: number
          restaurant_id: string
          setup_version: number
          sources: Json
          start_date: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          difference_limit?: number
          restaurant_id: string
          setup_version?: number
          sources?: Json
          start_date: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          difference_limit?: number
          restaurant_id?: string
          setup_version?: number
          sources?: Json
          start_date?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sales_posting_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_change_logs: {
        Row: {
          after_data: Json | null
          before_data: Json | null
          cascade_batch_id: string | null
          change_type: string
          changed_at: string
          changed_by: string | null
          created_at: string | null
          employee_id: string | null
          id: string
          notified_at: string | null
          reason: string | null
          restaurant_id: string
          shift_date_after: string | null
          shift_date_before: string | null
          shift_id: string | null
          tracked: boolean
        }
        Insert: {
          after_data?: Json | null
          before_data?: Json | null
          cascade_batch_id?: string | null
          change_type: string
          changed_at?: string
          changed_by?: string | null
          created_at?: string | null
          employee_id?: string | null
          id?: string
          notified_at?: string | null
          reason?: string | null
          restaurant_id: string
          shift_date_after?: string | null
          shift_date_before?: string | null
          shift_id?: string | null
          tracked?: boolean
        }
        Update: {
          after_data?: Json | null
          before_data?: Json | null
          cascade_batch_id?: string | null
          change_type?: string
          changed_at?: string
          changed_by?: string | null
          created_at?: string | null
          employee_id?: string | null
          id?: string
          notified_at?: string | null
          reason?: string | null
          restaurant_id?: string
          shift_date_after?: string | null
          shift_date_before?: string | null
          shift_id?: string | null
          tracked?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "schedule_change_logs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_change_logs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_change_logs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_change_logs_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_change_logs_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_notification_changes: {
        Row: {
          change_log_id: string
          employee_id: string
          notification_id: string
          restaurant_id: string
        }
        Insert: {
          change_log_id: string
          employee_id: string
          notification_id: string
          restaurant_id: string
        }
        Update: {
          change_log_id?: string
          employee_id?: string
          notification_id?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "schedule_notification_changes_change_log_id_fkey"
            columns: ["change_log_id"]
            isOneToOne: false
            referencedRelation: "schedule_change_logs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notification_changes_notification_id_fkey"
            columns: ["notification_id"]
            isOneToOne: false
            referencedRelation: "schedule_notifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notification_changes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_notifications: {
        Row: {
          attempts: number
          channels: string[]
          claimed_at: string
          created_at: string
          employee_id: string | null
          id: string
          last_error: string | null
          publication_id: string | null
          restaurant_id: string
          sent_at: string | null
          source: string
          status: string
          uncertain: boolean
        }
        Insert: {
          attempts?: number
          channels?: string[]
          claimed_at?: string
          created_at?: string
          employee_id?: string | null
          id?: string
          last_error?: string | null
          publication_id?: string | null
          restaurant_id: string
          sent_at?: string | null
          source: string
          status?: string
          uncertain?: boolean
        }
        Update: {
          attempts?: number
          channels?: string[]
          claimed_at?: string
          created_at?: string
          employee_id?: string | null
          id?: string
          last_error?: string | null
          publication_id?: string | null
          restaurant_id?: string
          sent_at?: string | null
          source?: string
          status?: string
          uncertain?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "schedule_notifications_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notifications_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notifications_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notifications_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notifications_publication_id_fkey"
            columns: ["publication_id"]
            isOneToOne: false
            referencedRelation: "schedule_publications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_notifications_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_plan_templates: {
        Row: {
          created_at: string
          id: string
          name: string
          restaurant_id: string
          shift_count: number
          shifts: Json
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          restaurant_id: string
          shift_count: number
          shifts: Json
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          restaurant_id?: string
          shift_count?: number
          shifts?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "schedule_plan_templates_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_publications: {
        Row: {
          created_at: string | null
          id: string
          notes: string | null
          notification_sent: boolean
          open_shifts_broadcast_at: string | null
          open_shifts_broadcast_by: string | null
          published_at: string
          published_by: string
          restaurant_id: string
          shift_count: number
          week_end_date: string
          week_start_date: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          notes?: string | null
          notification_sent?: boolean
          open_shifts_broadcast_at?: string | null
          open_shifts_broadcast_by?: string | null
          published_at?: string
          published_by: string
          restaurant_id: string
          shift_count?: number
          week_end_date: string
          week_start_date: string
        }
        Update: {
          created_at?: string | null
          id?: string
          notes?: string | null
          notification_sent?: boolean
          open_shifts_broadcast_at?: string | null
          open_shifts_broadcast_by?: string | null
          published_at?: string
          published_by?: string
          restaurant_id?: string
          shift_count?: number
          week_end_date?: string
          week_start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "schedule_publications_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_retractions: {
        Row: {
          employee_ids: string[]
          id: string
          notified_at: string | null
          publication_id: string | null
          reason: string | null
          restaurant_id: string
          retracted_at: string
          retracted_by: string | null
          shift_count: number
          week_end_date: string
          week_start_date: string
        }
        Insert: {
          employee_ids?: string[]
          id?: string
          notified_at?: string | null
          publication_id?: string | null
          reason?: string | null
          restaurant_id: string
          retracted_at?: string
          retracted_by?: string | null
          shift_count?: number
          week_end_date: string
          week_start_date: string
        }
        Update: {
          employee_ids?: string[]
          id?: string
          notified_at?: string | null
          publication_id?: string | null
          reason?: string | null
          restaurant_id?: string
          retracted_at?: string
          retracted_by?: string | null
          shift_count?: number
          week_end_date?: string
          week_start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "schedule_retractions_publication_id_fkey"
            columns: ["publication_id"]
            isOneToOne: false
            referencedRelation: "schedule_publications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_retractions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_template_applications: {
        Row: {
          applied_at: string
          applied_by: string | null
          id: string
          mode: string
          restaurant_id: string
          slots: string[]
          template_id: string | null
          week_start: string
          written: Json
        }
        Insert: {
          applied_at?: string
          applied_by?: string | null
          id?: string
          mode: string
          restaurant_id: string
          slots: string[]
          template_id?: string | null
          week_start: string
          written: Json
        }
        Update: {
          applied_at?: string
          applied_by?: string | null
          id?: string
          mode?: string
          restaurant_id?: string
          slots?: string[]
          template_id?: string | null
          week_start?: string
          written?: Json
        }
        Relationships: [
          {
            foreignKeyName: "schedule_template_applications_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schedule_template_applications_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "schedule_plan_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      scim_group_members: {
        Row: {
          created_at: string
          group_id: string
          id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          group_id: string
          id?: string
          user_id: string
        }
        Update: {
          created_at?: string
          group_id?: string
          id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scim_group_members_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "scim_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scim_group_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "scim_users"
            referencedColumns: ["id"]
          },
        ]
      }
      scim_groups: {
        Row: {
          created_at: string
          display_name: string
          external_id: string | null
          id: string
          restaurant_id: string
          scim_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name: string
          external_id?: string | null
          id?: string
          restaurant_id: string
          scim_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          external_id?: string | null
          id?: string
          restaurant_id?: string
          scim_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      scim_users: {
        Row: {
          active: boolean
          created_at: string
          email: string
          external_id: string | null
          family_name: string | null
          given_name: string | null
          id: string
          restaurant_id: string
          scim_id: string
          updated_at: string
          user_id: string | null
          user_name: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          email: string
          external_id?: string | null
          family_name?: string | null
          given_name?: string | null
          id?: string
          restaurant_id: string
          scim_id: string
          updated_at?: string
          user_id?: string | null
          user_name: string
        }
        Update: {
          active?: boolean
          created_at?: string
          email?: string
          external_id?: string | null
          family_name?: string | null
          given_name?: string | null
          id?: string
          restaurant_id?: string
          scim_id?: string
          updated_at?: string
          user_id?: string | null
          user_name?: string
        }
        Relationships: []
      }
      security_audit_log: {
        Row: {
          created_at: string
          event_type: string
          id: string
          ip_address: unknown
          metadata: Json | null
          restaurant_id: string | null
          user_agent: string | null
          user_id: string | null
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          ip_address?: unknown
          metadata?: Json | null
          restaurant_id?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          ip_address?: unknown
          metadata?: Json | null
          restaurant_id?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "security_audit_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      security_events: {
        Row: {
          created_at: string | null
          details: Json | null
          event_type: string
          id: string
          ip_address: unknown
          restaurant_id: string | null
          severity: string | null
          user_agent: string | null
          user_id: string | null
        }
        Insert: {
          created_at?: string | null
          details?: Json | null
          event_type: string
          id?: string
          ip_address?: unknown
          restaurant_id?: string | null
          severity?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          details?: Json | null
          event_type?: string
          id?: string
          ip_address?: unknown
          restaurant_id?: string | null
          severity?: string | null
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      shift_templates: {
        Row: {
          area: string | null
          break_duration: number
          capacity: number
          created_at: string | null
          days: number[]
          end_time: string
          id: string
          is_active: boolean
          name: string
          position: string
          restaurant_id: string
          start_time: string
          updated_at: string | null
        }
        Insert: {
          area?: string | null
          break_duration?: number
          capacity?: number
          created_at?: string | null
          days?: number[]
          end_time: string
          id?: string
          is_active?: boolean
          name: string
          position: string
          restaurant_id: string
          start_time: string
          updated_at?: string | null
        }
        Update: {
          area?: string | null
          break_duration?: number
          capacity?: number
          created_at?: string | null
          days?: number[]
          end_time?: string
          id?: string
          is_active?: boolean
          name?: string
          position?: string
          restaurant_id?: string
          start_time?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shift_templates_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_trade_pickup_refusals: {
        Row: {
          attempts: number
          created_at: string
          employee_id: string
          id: string
          reasons: Json
          restaurant_id: string
          trade_id: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          employee_id: string
          id?: string
          reasons: Json
          restaurant_id: string
          trade_id: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          employee_id?: string
          id?: string
          reasons?: Json
          restaurant_id?: string
          trade_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_trade_pickup_refusals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_pickup_refusals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_pickup_refusals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_pickup_refusals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_pickup_refusals_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_pickup_refusals_trade_id_fkey"
            columns: ["trade_id"]
            isOneToOne: false
            referencedRelation: "shift_trades"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_trade_reminders: {
        Row: {
          id: string
          restaurant_id: string
          sent_at: string
          shift_trade_id: string
          stage: string
        }
        Insert: {
          id?: string
          restaurant_id: string
          sent_at?: string
          shift_trade_id: string
          stage: string
        }
        Update: {
          id?: string
          restaurant_id?: string
          sent_at?: string
          shift_trade_id?: string
          stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_trade_reminders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trade_reminders_shift_trade_id_fkey"
            columns: ["shift_trade_id"]
            isOneToOne: false
            referencedRelation: "shift_trades"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_trades: {
        Row: {
          accepted_by_employee_id: string | null
          cancel_reason: string | null
          created_at: string | null
          id: string
          manager_note: string | null
          offered_by_employee_id: string
          offered_shift_id: string
          reason: string | null
          requested_shift_id: string | null
          restaurant_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          target_employee_id: string | null
          updated_at: string | null
        }
        Insert: {
          accepted_by_employee_id?: string | null
          cancel_reason?: string | null
          created_at?: string | null
          id?: string
          manager_note?: string | null
          offered_by_employee_id: string
          offered_shift_id: string
          reason?: string | null
          requested_shift_id?: string | null
          restaurant_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          target_employee_id?: string | null
          updated_at?: string | null
        }
        Update: {
          accepted_by_employee_id?: string | null
          cancel_reason?: string | null
          created_at?: string | null
          id?: string
          manager_note?: string | null
          offered_by_employee_id?: string
          offered_shift_id?: string
          reason?: string | null
          requested_shift_id?: string | null
          restaurant_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          target_employee_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shift_trades_accepted_by_employee_id_fkey"
            columns: ["accepted_by_employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_accepted_by_employee_id_fkey"
            columns: ["accepted_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_accepted_by_employee_id_fkey"
            columns: ["accepted_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_accepted_by_employee_id_fkey"
            columns: ["accepted_by_employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_offered_by_employee_id_fkey"
            columns: ["offered_by_employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_offered_by_employee_id_fkey"
            columns: ["offered_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_offered_by_employee_id_fkey"
            columns: ["offered_by_employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_offered_by_employee_id_fkey"
            columns: ["offered_by_employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_offered_shift_id_fkey"
            columns: ["offered_shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_requested_shift_id_fkey"
            columns: ["requested_shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_target_employee_id_fkey"
            columns: ["target_employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_target_employee_id_fkey"
            columns: ["target_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_target_employee_id_fkey"
            columns: ["target_employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_trades_target_employee_id_fkey"
            columns: ["target_employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
        ]
      }
      shift4_charges: {
        Row: {
          amount: number
          captured: boolean
          charge_id: string
          created_at: string
          created_at_ts: number
          created_time: string
          currency: string
          description: string | null
          id: string
          merchant_id: string
          raw_json: Json | null
          refunded: boolean
          restaurant_id: string
          service_date: string | null
          service_time: string | null
          status: string
          synced_at: string
          tip_amount: number | null
          updated_at: string
        }
        Insert: {
          amount: number
          captured?: boolean
          charge_id: string
          created_at?: string
          created_at_ts: number
          created_time: string
          currency?: string
          description?: string | null
          id?: string
          merchant_id: string
          raw_json?: Json | null
          refunded?: boolean
          restaurant_id: string
          service_date?: string | null
          service_time?: string | null
          status: string
          synced_at?: string
          tip_amount?: number | null
          updated_at?: string
        }
        Update: {
          amount?: number
          captured?: boolean
          charge_id?: string
          created_at?: string
          created_at_ts?: number
          created_time?: string
          currency?: string
          description?: string | null
          id?: string
          merchant_id?: string
          raw_json?: Json | null
          refunded?: boolean
          restaurant_id?: string
          service_date?: string | null
          service_time?: string | null
          status?: string
          synced_at?: string
          tip_amount?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift4_charges_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift4_connections: {
        Row: {
          connected_at: string
          connection_status: string | null
          created_at: string
          email: string | null
          environment: string
          id: string
          initial_sync_done: boolean | null
          is_active: boolean | null
          last_error: string | null
          last_error_at: string | null
          last_sync_at: string | null
          last_sync_time: string | null
          lighthouse_location_ids: Json | null
          lighthouse_token: string | null
          lighthouse_token_expires_at: string | null
          merchant_id: string
          password: string | null
          restaurant_id: string
          secret_key: string | null
          sync_cursor: number | null
          updated_at: string
        }
        Insert: {
          connected_at?: string
          connection_status?: string | null
          created_at?: string
          email?: string | null
          environment?: string
          id?: string
          initial_sync_done?: boolean | null
          is_active?: boolean | null
          last_error?: string | null
          last_error_at?: string | null
          last_sync_at?: string | null
          last_sync_time?: string | null
          lighthouse_location_ids?: Json | null
          lighthouse_token?: string | null
          lighthouse_token_expires_at?: string | null
          merchant_id: string
          password?: string | null
          restaurant_id: string
          secret_key?: string | null
          sync_cursor?: number | null
          updated_at?: string
        }
        Update: {
          connected_at?: string
          connection_status?: string | null
          created_at?: string
          email?: string | null
          environment?: string
          id?: string
          initial_sync_done?: boolean | null
          is_active?: boolean | null
          last_error?: string | null
          last_error_at?: string | null
          last_sync_at?: string | null
          last_sync_time?: string | null
          lighthouse_location_ids?: Json | null
          lighthouse_token?: string | null
          lighthouse_token_expires_at?: string | null
          merchant_id?: string
          password?: string | null
          restaurant_id?: string
          secret_key?: string | null
          sync_cursor?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift4_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift4_refunds: {
        Row: {
          amount: number
          charge_id: string
          created_at: string
          created_at_ts: number
          created_time: string
          currency: string
          id: string
          merchant_id: string
          raw_json: Json | null
          reason: string | null
          refund_id: string
          restaurant_id: string
          service_date: string | null
          status: string
          synced_at: string
          updated_at: string
        }
        Insert: {
          amount: number
          charge_id: string
          created_at?: string
          created_at_ts: number
          created_time: string
          currency?: string
          id?: string
          merchant_id: string
          raw_json?: Json | null
          reason?: string | null
          refund_id: string
          restaurant_id: string
          service_date?: string | null
          status: string
          synced_at?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          charge_id?: string
          created_at?: string
          created_at_ts?: number
          created_time?: string
          currency?: string
          id?: string
          merchant_id?: string
          raw_json?: Json | null
          reason?: string | null
          refund_id?: string
          restaurant_id?: string
          service_date?: string | null
          status?: string
          synced_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift4_refunds_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift4_webhook_events: {
        Row: {
          created_at: string
          event_id: string
          event_type: string
          id: string
          object_id: string
          processed: boolean
          processed_at: string | null
          raw_json: Json
          restaurant_id: string
        }
        Insert: {
          created_at?: string
          event_id: string
          event_type: string
          id?: string
          object_id: string
          processed?: boolean
          processed_at?: string | null
          raw_json: Json
          restaurant_id: string
        }
        Update: {
          created_at?: string
          event_id?: string
          event_type?: string
          id?: string
          object_id?: string
          processed?: boolean
          processed_at?: string | null
          raw_json?: Json
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift4_webhook_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      shifts: {
        Row: {
          break_duration: number | null
          created_at: string | null
          employee_id: string
          end_time: string
          id: string
          is_published: boolean
          is_recurring: boolean | null
          locked: boolean
          notes: string | null
          position: string
          published_at: string | null
          published_by: string | null
          recurrence_parent_id: string | null
          recurrence_pattern: Json | null
          restaurant_id: string
          shift_template_id: string | null
          source: string
          source_id: string | null
          source_type: string | null
          start_time: string
          status: string
          updated_at: string | null
        }
        Insert: {
          break_duration?: number | null
          created_at?: string | null
          employee_id: string
          end_time: string
          id?: string
          is_published?: boolean
          is_recurring?: boolean | null
          locked?: boolean
          notes?: string | null
          position: string
          published_at?: string | null
          published_by?: string | null
          recurrence_parent_id?: string | null
          recurrence_pattern?: Json | null
          restaurant_id: string
          shift_template_id?: string | null
          source?: string
          source_id?: string | null
          source_type?: string | null
          start_time: string
          status?: string
          updated_at?: string | null
        }
        Update: {
          break_duration?: number | null
          created_at?: string | null
          employee_id?: string
          end_time?: string
          id?: string
          is_published?: boolean
          is_recurring?: boolean | null
          locked?: boolean
          notes?: string | null
          position?: string
          published_at?: string | null
          published_by?: string | null
          recurrence_parent_id?: string | null
          recurrence_pattern?: Json | null
          restaurant_id?: string
          shift_template_id?: string | null
          source?: string
          source_id?: string | null
          source_type?: string | null
          start_time?: string
          status?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_recurrence_parent_id_fkey"
            columns: ["recurrence_parent_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shifts_shift_template_id_fkey"
            columns: ["shift_template_id"]
            isOneToOne: false
            referencedRelation: "shift_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      sling_connections: {
        Row: {
          auth_token: string | null
          connection_status: string
          created_at: string
          email: string
          id: string
          initial_sync_done: boolean
          is_active: boolean
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          password_encrypted: string
          restaurant_id: string
          sling_org_id: number | null
          sling_org_name: string | null
          sync_cursor: number
          token_fetched_at: string | null
          updated_at: string
        }
        Insert: {
          auth_token?: string | null
          connection_status?: string
          created_at?: string
          email: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          password_encrypted: string
          restaurant_id: string
          sling_org_id?: number | null
          sling_org_name?: string | null
          sync_cursor?: number
          token_fetched_at?: string | null
          updated_at?: string
        }
        Update: {
          auth_token?: string | null
          connection_status?: string
          created_at?: string
          email?: string
          id?: string
          initial_sync_done?: boolean
          is_active?: boolean
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          password_encrypted?: string
          restaurant_id?: string
          sling_org_id?: number | null
          sling_org_name?: string | null
          sync_cursor?: number
          token_fetched_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sling_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      sling_shifts: {
        Row: {
          break_duration: number | null
          created_at: string
          end_time: string | null
          id: string
          location: string | null
          position: string | null
          raw_json: Json | null
          restaurant_id: string
          shift_date: string | null
          sling_shift_id: number
          sling_user_id: number | null
          start_time: string | null
          status: string | null
          updated_at: string
        }
        Insert: {
          break_duration?: number | null
          created_at?: string
          end_time?: string | null
          id?: string
          location?: string | null
          position?: string | null
          raw_json?: Json | null
          restaurant_id: string
          shift_date?: string | null
          sling_shift_id: number
          sling_user_id?: number | null
          start_time?: string | null
          status?: string | null
          updated_at?: string
        }
        Update: {
          break_duration?: number | null
          created_at?: string
          end_time?: string | null
          id?: string
          location?: string | null
          position?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          shift_date?: string | null
          sling_shift_id?: number
          sling_user_id?: number | null
          start_time?: string | null
          status?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sling_shifts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      sling_timesheets: {
        Row: {
          created_at: string
          id: string
          punch_time: string
          punch_type: string
          raw_json: Json | null
          restaurant_id: string
          sling_shift_id: number | null
          sling_timesheet_id: number
          sling_user_id: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          punch_time: string
          punch_type: string
          raw_json?: Json | null
          restaurant_id: string
          sling_shift_id?: number | null
          sling_timesheet_id: number
          sling_user_id: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          punch_time?: string
          punch_type?: string
          raw_json?: Json | null
          restaurant_id?: string
          sling_shift_id?: number | null
          sling_timesheet_id?: number
          sling_user_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sling_timesheets_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      sling_users: {
        Row: {
          created_at: string
          email: string | null
          id: string
          is_active: boolean | null
          lastname: string | null
          name: string | null
          position: string | null
          raw_json: Json | null
          restaurant_id: string
          sling_user_id: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          email?: string | null
          id?: string
          is_active?: boolean | null
          lastname?: string | null
          name?: string | null
          position?: string | null
          raw_json?: Json | null
          restaurant_id: string
          sling_user_id: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string | null
          id?: string
          is_active?: boolean | null
          lastname?: string | null
          name?: string | null
          position?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          sling_user_id?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sling_users_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_catalog_objects: {
        Row: {
          category_id: string | null
          created_at: string
          id: string
          modifier_list_ids: string[] | null
          name: string | null
          object_id: string
          object_type: string
          parent_id: string | null
          raw_json: Json | null
          restaurant_id: string
          sku: string | null
          updated_at: string
          version: number | null
        }
        Insert: {
          category_id?: string | null
          created_at?: string
          id?: string
          modifier_list_ids?: string[] | null
          name?: string | null
          object_id: string
          object_type: string
          parent_id?: string | null
          raw_json?: Json | null
          restaurant_id: string
          sku?: string | null
          updated_at?: string
          version?: number | null
        }
        Update: {
          category_id?: string | null
          created_at?: string
          id?: string
          modifier_list_ids?: string[] | null
          name?: string | null
          object_id?: string
          object_type?: string
          parent_id?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          sku?: string | null
          updated_at?: string
          version?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "square_catalog_objects_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_connections: {
        Row: {
          access_token: string
          connected_at: string
          created_at: string
          expires_at: string | null
          id: string
          last_refreshed_at: string | null
          merchant_id: string
          refresh_token: string | null
          restaurant_id: string
          scopes: string[] | null
          updated_at: string
        }
        Insert: {
          access_token: string
          connected_at?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          last_refreshed_at?: string | null
          merchant_id: string
          refresh_token?: string | null
          restaurant_id: string
          scopes?: string[] | null
          updated_at?: string
        }
        Update: {
          access_token?: string
          connected_at?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          last_refreshed_at?: string | null
          merchant_id?: string
          refresh_token?: string | null
          restaurant_id?: string
          scopes?: string[] | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_locations: {
        Row: {
          address: Json | null
          connection_id: string
          created_at: string
          currency: string | null
          id: string
          location_id: string
          name: string | null
          restaurant_id: string
          timezone: string | null
          updated_at: string
        }
        Insert: {
          address?: Json | null
          connection_id: string
          created_at?: string
          currency?: string | null
          id?: string
          location_id: string
          name?: string | null
          restaurant_id: string
          timezone?: string | null
          updated_at?: string
        }
        Update: {
          address?: Json | null
          connection_id?: string
          created_at?: string
          currency?: string | null
          id?: string
          location_id?: string
          name?: string | null
          restaurant_id?: string
          timezone?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_locations_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "square_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "square_locations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_order_line_items: {
        Row: {
          base_price_money: number | null
          catalog_object_id: string | null
          category_id: string | null
          created_at: string
          id: string
          modifiers: Json | null
          name: string | null
          order_id: string
          quantity: number | null
          raw_json: Json | null
          restaurant_id: string
          total_money: number | null
          uid: string
        }
        Insert: {
          base_price_money?: number | null
          catalog_object_id?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          modifiers?: Json | null
          name?: string | null
          order_id: string
          quantity?: number | null
          raw_json?: Json | null
          restaurant_id: string
          total_money?: number | null
          uid: string
        }
        Update: {
          base_price_money?: number | null
          catalog_object_id?: string | null
          category_id?: string | null
          created_at?: string
          id?: string
          modifiers?: Json | null
          name?: string | null
          order_id?: string
          quantity?: number | null
          raw_json?: Json | null
          restaurant_id?: string
          total_money?: number | null
          uid?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_order_line_items_order_fkey"
            columns: ["order_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "square_orders"
            referencedColumns: ["order_id", "restaurant_id"]
          },
          {
            foreignKeyName: "square_order_line_items_order_id_restaurant_id_fkey"
            columns: ["order_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "square_orders"
            referencedColumns: ["order_id", "restaurant_id"]
          },
          {
            foreignKeyName: "square_order_line_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_orders: {
        Row: {
          closed_at: string | null
          created_at: string | null
          gross_sales_money: number | null
          id: string
          location_id: string
          net_amounts_money: number | null
          order_id: string
          raw_json: Json | null
          restaurant_id: string
          service_date: string | null
          source: string | null
          state: string | null
          synced_at: string
          total_discount_money: number | null
          total_service_charge_money: number | null
          total_tax_money: number | null
          total_tip_money: number | null
          updated_at: string | null
        }
        Insert: {
          closed_at?: string | null
          created_at?: string | null
          gross_sales_money?: number | null
          id?: string
          location_id: string
          net_amounts_money?: number | null
          order_id: string
          raw_json?: Json | null
          restaurant_id: string
          service_date?: string | null
          source?: string | null
          state?: string | null
          synced_at?: string
          total_discount_money?: number | null
          total_service_charge_money?: number | null
          total_tax_money?: number | null
          total_tip_money?: number | null
          updated_at?: string | null
        }
        Update: {
          closed_at?: string | null
          created_at?: string | null
          gross_sales_money?: number | null
          id?: string
          location_id?: string
          net_amounts_money?: number | null
          order_id?: string
          raw_json?: Json | null
          restaurant_id?: string
          service_date?: string | null
          source?: string | null
          state?: string | null
          synced_at?: string
          total_discount_money?: number | null
          total_service_charge_money?: number | null
          total_tax_money?: number | null
          total_tip_money?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "square_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_payments: {
        Row: {
          amount_money: number | null
          created_at: string | null
          id: string
          location_id: string
          order_id: string | null
          payment_id: string
          processing_fee_money: number | null
          raw_json: Json | null
          restaurant_id: string
          status: string | null
          synced_at: string
          tip_money: number | null
        }
        Insert: {
          amount_money?: number | null
          created_at?: string | null
          id?: string
          location_id: string
          order_id?: string | null
          payment_id: string
          processing_fee_money?: number | null
          raw_json?: Json | null
          restaurant_id: string
          status?: string | null
          synced_at?: string
          tip_money?: number | null
        }
        Update: {
          amount_money?: number | null
          created_at?: string | null
          id?: string
          location_id?: string
          order_id?: string | null
          payment_id?: string
          processing_fee_money?: number | null
          raw_json?: Json | null
          restaurant_id?: string
          status?: string | null
          synced_at?: string
          tip_money?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "square_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_refunds: {
        Row: {
          amount_money: number | null
          created_at: string | null
          id: string
          order_id: string | null
          payment_id: string | null
          raw_json: Json | null
          refund_id: string
          restaurant_id: string
          status: string | null
          synced_at: string
        }
        Insert: {
          amount_money?: number | null
          created_at?: string | null
          id?: string
          order_id?: string | null
          payment_id?: string | null
          raw_json?: Json | null
          refund_id: string
          restaurant_id: string
          status?: string | null
          synced_at?: string
        }
        Update: {
          amount_money?: number | null
          created_at?: string | null
          id?: string
          order_id?: string | null
          payment_id?: string | null
          raw_json?: Json | null
          refund_id?: string
          restaurant_id?: string
          status?: string | null
          synced_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "square_refunds_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_shifts: {
        Row: {
          break_seconds: number | null
          end_at: string | null
          hourly_rate_money: number | null
          id: string
          location_id: string
          overtime_seconds: number | null
          raw_json: Json | null
          restaurant_id: string
          service_date: string | null
          shift_id: string
          start_at: string | null
          synced_at: string
          team_member_id: string | null
          total_wage_money: number | null
        }
        Insert: {
          break_seconds?: number | null
          end_at?: string | null
          hourly_rate_money?: number | null
          id?: string
          location_id: string
          overtime_seconds?: number | null
          raw_json?: Json | null
          restaurant_id: string
          service_date?: string | null
          shift_id: string
          start_at?: string | null
          synced_at?: string
          team_member_id?: string | null
          total_wage_money?: number | null
        }
        Update: {
          break_seconds?: number | null
          end_at?: string | null
          hourly_rate_money?: number | null
          id?: string
          location_id?: string
          overtime_seconds?: number | null
          raw_json?: Json | null
          restaurant_id?: string
          service_date?: string | null
          shift_id?: string
          start_at?: string | null
          synced_at?: string
          team_member_id?: string | null
          total_wage_money?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "square_shifts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      square_team_members: {
        Row: {
          created_at: string
          id: string
          name: string | null
          raw_json: Json | null
          restaurant_id: string
          status: string | null
          team_member_id: string
          updated_at: string
          wage_default_money: number | null
        }
        Insert: {
          created_at?: string
          id?: string
          name?: string | null
          raw_json?: Json | null
          restaurant_id: string
          status?: string | null
          team_member_id: string
          updated_at?: string
          wage_default_money?: number | null
        }
        Update: {
          created_at?: string
          id?: string
          name?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          status?: string | null
          team_member_id?: string
          updated_at?: string
          wage_default_money?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "square_team_members_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      staffing_settings: {
        Row: {
          avg_ticket_size: number
          coverage_floor_mode: string
          created_at: string
          id: string
          lookback_weeks: number
          manual_projections: Json | null
          min_crew: Json | null
          min_staff: number
          open_shifts_enabled: boolean
          require_shift_claim_approval: boolean
          restaurant_id: string
          target_labor_pct: number
          target_splh: number
          timeoff_notice_days: number
          timeoff_notice_mode: string
          timeoff_sameday_limit: number
          timeoff_sameday_mode: string
          trade_auto_expire: boolean
          trade_deadline_hours: number
          trade_deadline_mode: string
          trade_overtime_mode: string
          trade_position_mode: string
          updated_at: string
        }
        Insert: {
          avg_ticket_size?: number
          coverage_floor_mode?: string
          created_at?: string
          id?: string
          lookback_weeks?: number
          manual_projections?: Json | null
          min_crew?: Json | null
          min_staff?: number
          open_shifts_enabled?: boolean
          require_shift_claim_approval?: boolean
          restaurant_id: string
          target_labor_pct?: number
          target_splh?: number
          timeoff_notice_days?: number
          timeoff_notice_mode?: string
          timeoff_sameday_limit?: number
          timeoff_sameday_mode?: string
          trade_auto_expire?: boolean
          trade_deadline_hours?: number
          trade_deadline_mode?: string
          trade_overtime_mode?: string
          trade_position_mode?: string
          updated_at?: string
        }
        Update: {
          avg_ticket_size?: number
          coverage_floor_mode?: string
          created_at?: string
          id?: string
          lookback_weeks?: number
          manual_projections?: Json | null
          min_crew?: Json | null
          min_staff?: number
          open_shifts_enabled?: boolean
          require_shift_claim_approval?: boolean
          restaurant_id?: string
          target_labor_pct?: number
          target_splh?: number
          timeoff_notice_days?: number
          timeoff_notice_mode?: string
          timeoff_sameday_limit?: number
          timeoff_sameday_mode?: string
          trade_auto_expire?: boolean
          trade_deadline_hours?: number
          trade_deadline_mode?: string
          trade_overtime_mode?: string
          trade_position_mode?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "staffing_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      stripe_connected_accounts: {
        Row: {
          account_type: string
          charges_enabled: boolean
          created_at: string
          details_submitted: boolean
          id: string
          onboarding_complete: boolean
          payouts_enabled: boolean
          restaurant_id: string
          stripe_account_id: string
          updated_at: string
        }
        Insert: {
          account_type: string
          charges_enabled?: boolean
          created_at?: string
          details_submitted?: boolean
          id?: string
          onboarding_complete?: boolean
          payouts_enabled?: boolean
          restaurant_id: string
          stripe_account_id: string
          updated_at?: string
        }
        Update: {
          account_type?: string
          charges_enabled?: boolean
          created_at?: string
          details_submitted?: boolean
          id?: string
          onboarding_complete?: boolean
          payouts_enabled?: boolean
          restaurant_id?: string
          stripe_account_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stripe_connected_accounts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      stripe_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          processed_at: string
          stripe_event_id: string
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          processed_at?: string
          stripe_event_id: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          processed_at?: string
          stripe_event_id?: string
        }
        Relationships: []
      }
      supplier_categorization_rules: {
        Row: {
          auto_apply: boolean | null
          created_at: string | null
          default_category_id: string | null
          id: string
          restaurant_id: string
          supplier_id: string
          updated_at: string | null
        }
        Insert: {
          auto_apply?: boolean | null
          created_at?: string | null
          default_category_id?: string | null
          id?: string
          restaurant_id: string
          supplier_id: string
          updated_at?: string | null
        }
        Update: {
          auto_apply?: boolean | null
          created_at?: string | null
          default_category_id?: string | null
          id?: string
          restaurant_id?: string
          supplier_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "supplier_categorization_rules_default_category_id_fkey"
            columns: ["default_category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_categorization_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_categorization_rules_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_name_variations: {
        Row: {
          created_at: string | null
          id: string
          match_type: string
          name_variation: string
          restaurant_id: string
          supplier_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          match_type: string
          name_variation: string
          restaurant_id: string
          supplier_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          match_type?: string
          name_variation?: string
          restaurant_id?: string
          supplier_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_name_variations_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_name_variations_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          address: string | null
          contact_email: string | null
          contact_phone: string | null
          created_at: string
          id: string
          is_active: boolean
          name: string
          notes: string | null
          restaurant_id: string
          updated_at: string
          website: string | null
        }
        Insert: {
          address?: string | null
          contact_email?: string | null
          contact_phone?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          restaurant_id: string
          updated_at?: string
          website?: string | null
        }
        Update: {
          address?: string | null
          contact_email?: string | null
          contact_phone?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          restaurant_id?: string
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      tax_line_map: {
        Row: {
          account_id: string
          note: string
          restaurant_id: string
          tax_form: string
          tax_line: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          account_id: string
          note?: string
          restaurant_id: string
          tax_form?: string
          tax_line: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          note?: string
          restaurant_id?: string
          tax_form?: string
          tax_line?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tax_line_map_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "tax_line_map_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      tax_package_pages: {
        Row: {
          package_id: string
          page: number
          restaurant_id: string
          rows: Json
          section: string
        }
        Insert: {
          package_id: string
          page: number
          restaurant_id: string
          rows: Json
          section: string
        }
        Update: {
          package_id?: string
          page?: number
          restaurant_id?: string
          rows?: Json
          section?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_package_pages_package_id_restaurant_id_fkey"
            columns: ["package_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "tax_packages"
            referencedColumns: ["id", "restaurant_id"]
          },
        ]
      }
      tax_packages: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          is_period_over: boolean
          ledger_events: number
          locked_at: string | null
          locked_by: string | null
          manifest: Json
          months: Json
          package_number: number
          period_end: string
          period_start: string
          restaurant_id: string
          restaurant_name: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_period_over: boolean
          ledger_events: number
          locked_at?: string | null
          locked_by?: string | null
          manifest: Json
          months: Json
          package_number?: never
          period_end: string
          period_start: string
          restaurant_id: string
          restaurant_name: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_period_over?: boolean
          ledger_events?: number
          locked_at?: string | null
          locked_by?: string | null
          manifest?: Json
          months?: Json
          package_number?: never
          period_end?: string
          period_start?: string
          restaurant_id?: string
          restaurant_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "tax_packages_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      template_hours_cascade_batches: {
        Row: {
          after_end_time: string
          after_start_time: string
          before_end_time: string
          before_start_time: string
          changed_by: string | null
          created_at: string
          id: string
          restaurant_id: string
          shift_template_id: string
        }
        Insert: {
          after_end_time: string
          after_start_time: string
          before_end_time: string
          before_start_time: string
          changed_by?: string | null
          created_at?: string
          id: string
          restaurant_id: string
          shift_template_id: string
        }
        Update: {
          after_end_time?: string
          after_start_time?: string
          before_end_time?: string
          before_start_time?: string
          changed_by?: string | null
          created_at?: string
          id?: string
          restaurant_id?: string
          shift_template_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "template_hours_cascade_batches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "template_hours_cascade_batches_shift_template_id_fkey"
            columns: ["shift_template_id"]
            isOneToOne: false
            referencedRelation: "shift_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      time_off_requests: {
        Row: {
          created_at: string | null
          employee_id: string
          end_date: string
          id: string
          reason: string | null
          requested_at: string | null
          restaurant_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          start_date: string
          status: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          employee_id: string
          end_date: string
          id?: string
          reason?: string | null
          requested_at?: string | null
          restaurant_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          start_date: string
          status?: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          employee_id?: string
          end_date?: string
          id?: string
          reason?: string | null
          requested_at?: string | null
          restaurant_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          start_date?: string
          status?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "time_off_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_off_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_off_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_off_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_off_requests_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      time_punch_audit_log: {
        Row: {
          action: string
          after: Json | null
          before: Json | null
          changed_by: string
          created_at: string
          employee_id: string
          id: string
          punch_id: string
          reason: string
          restaurant_id: string
          source: string
        }
        Insert: {
          action: string
          after?: Json | null
          before?: Json | null
          changed_by: string
          created_at?: string
          employee_id: string
          id?: string
          punch_id: string
          reason: string
          restaurant_id: string
          source?: string
        }
        Update: {
          action?: string
          after?: Json | null
          before?: Json | null
          changed_by?: string
          created_at?: string
          employee_id?: string
          id?: string
          punch_id?: string
          reason?: string
          restaurant_id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "time_punch_audit_log_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      time_punches: {
        Row: {
          created_at: string | null
          created_by: string | null
          device_info: string | null
          employee_id: string
          id: string
          location: Json | null
          modified_by: string | null
          notes: string | null
          photo_path: string | null
          punch_time: string
          punch_type: string
          restaurant_id: string
          shift_id: string | null
          source_id: string | null
          source_type: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          device_info?: string | null
          employee_id: string
          id?: string
          location?: Json | null
          modified_by?: string | null
          notes?: string | null
          photo_path?: string | null
          punch_time?: string
          punch_type: string
          restaurant_id: string
          shift_id?: string | null
          source_id?: string | null
          source_type?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          device_info?: string | null
          employee_id?: string
          id?: string
          location?: Json | null
          modified_by?: string | null
          notes?: string | null
          photo_path?: string | null
          punch_time?: string
          punch_type?: string
          restaurant_id?: string
          shift_id?: string | null
          source_id?: string | null
          source_type?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "time_punches_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_punches_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_punches_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_punches_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_punches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_punches_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_contribution_pools: {
        Row: {
          active: boolean
          contribution_percentage: number
          created_at: string | null
          eligible_employee_ids: string[]
          id: string
          name: string
          restaurant_id: string
          role_weights: Json | null
          settings_id: string
          share_method: string
          sort_order: number
          updated_at: string | null
        }
        Insert: {
          active?: boolean
          contribution_percentage: number
          created_at?: string | null
          eligible_employee_ids?: string[]
          id?: string
          name: string
          restaurant_id: string
          role_weights?: Json | null
          settings_id: string
          share_method: string
          sort_order?: number
          updated_at?: string | null
        }
        Update: {
          active?: boolean
          contribution_percentage?: number
          created_at?: string | null
          eligible_employee_ids?: string[]
          id?: string
          name?: string
          restaurant_id?: string
          role_weights?: Json | null
          settings_id?: string
          share_method?: string
          sort_order?: number
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_contribution_pools_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_contribution_pools_settings_id_fkey"
            columns: ["settings_id"]
            isOneToOne: false
            referencedRelation: "tip_pool_settings"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_disputes: {
        Row: {
          created_at: string | null
          dispute_type: string | null
          employee_id: string
          id: string
          message: string | null
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          restaurant_id: string
          status: string
          tip_split_id: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          dispute_type?: string | null
          employee_id: string
          id?: string
          message?: string | null
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id: string
          status?: string
          tip_split_id?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          dispute_type?: string | null
          employee_id?: string
          id?: string
          message?: string | null
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          restaurant_id?: string
          status?: string
          tip_split_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_disputes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_disputes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_disputes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_disputes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_disputes_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_disputes_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_payouts: {
        Row: {
          amount: number
          created_at: string | null
          employee_id: string
          id: string
          notes: string | null
          paid_by: string | null
          payout_date: string
          restaurant_id: string
          tip_split_id: string | null
          updated_at: string | null
        }
        Insert: {
          amount: number
          created_at?: string | null
          employee_id: string
          id?: string
          notes?: string | null
          paid_by?: string | null
          payout_date: string
          restaurant_id: string
          tip_split_id?: string | null
          updated_at?: string | null
        }
        Update: {
          amount?: number
          created_at?: string | null
          employee_id?: string
          id?: string
          notes?: string | null
          paid_by?: string | null
          payout_date?: string
          restaurant_id?: string
          tip_split_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_payouts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_payouts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_payouts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_payouts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_payouts_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_payouts_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_pool_allocations: {
        Row: {
          created_at: string | null
          id: string
          pool_id: string
          tip_split_id: string
          total_contributed: number
          total_distributed: number
          total_refunded: number
        }
        Insert: {
          created_at?: string | null
          id?: string
          pool_id: string
          tip_split_id: string
          total_contributed?: number
          total_distributed?: number
          total_refunded?: number
        }
        Update: {
          created_at?: string | null
          id?: string
          pool_id?: string
          tip_split_id?: string
          total_contributed?: number
          total_distributed?: number
          total_refunded?: number
        }
        Relationships: [
          {
            foreignKeyName: "tip_pool_allocations_pool_id_fkey"
            columns: ["pool_id"]
            isOneToOne: false
            referencedRelation: "tip_contribution_pools"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_pool_allocations_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_pool_settings: {
        Row: {
          active: boolean | null
          created_at: string | null
          created_by: string | null
          enabled_employee_ids: string[] | null
          id: string
          pooling_model: string
          restaurant_id: string
          role_percentages: Json
          role_weights: Json | null
          share_method: string | null
          split_cadence: string | null
          tip_source: string | null
          updated_at: string | null
        }
        Insert: {
          active?: boolean | null
          created_at?: string | null
          created_by?: string | null
          enabled_employee_ids?: string[] | null
          id?: string
          pooling_model?: string
          restaurant_id: string
          role_percentages?: Json
          role_weights?: Json | null
          share_method?: string | null
          split_cadence?: string | null
          tip_source?: string | null
          updated_at?: string | null
        }
        Update: {
          active?: boolean | null
          created_at?: string | null
          created_by?: string | null
          enabled_employee_ids?: string[] | null
          id?: string
          pooling_model?: string
          restaurant_id?: string
          role_percentages?: Json
          role_weights?: Json | null
          share_method?: string | null
          split_cadence?: string | null
          tip_source?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_pool_settings_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_server_earnings: {
        Row: {
          created_at: string | null
          earned_amount: number
          employee_id: string
          id: string
          refunded_amount: number
          retained_amount: number
          tip_split_id: string
        }
        Insert: {
          created_at?: string | null
          earned_amount?: number
          employee_id: string
          id?: string
          refunded_amount?: number
          retained_amount?: number
          tip_split_id: string
        }
        Update: {
          created_at?: string | null
          earned_amount?: number
          employee_id?: string
          id?: string
          refunded_amount?: number
          retained_amount?: number
          tip_split_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tip_server_earnings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_server_earnings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_server_earnings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_server_earnings_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_server_earnings_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_split_audit: {
        Row: {
          action: string
          changed_at: string | null
          changed_by: string | null
          changes: Json | null
          id: string
          reason: string | null
          split_reference: string
          tip_split_id: string | null
        }
        Insert: {
          action: string
          changed_at?: string | null
          changed_by?: string | null
          changes?: Json | null
          id?: string
          reason?: string | null
          split_reference: string
          tip_split_id?: string | null
        }
        Update: {
          action?: string
          changed_at?: string | null
          changed_by?: string | null
          changes?: Json | null
          id?: string
          reason?: string | null
          split_reference?: string
          tip_split_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_split_audit_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_split_exclusions: {
        Row: {
          created_at: string
          employee_id: string
          excluded_by: string | null
          id: string
          reason: string
          restaurant_id: string
          tip_split_id: string
        }
        Insert: {
          created_at?: string
          employee_id: string
          excluded_by?: string | null
          id?: string
          reason: string
          restaurant_id: string
          tip_split_id: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          excluded_by?: string | null
          id?: string
          reason?: string
          restaurant_id?: string
          tip_split_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tip_split_exclusions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_exclusions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_exclusions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_exclusions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_exclusions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_exclusions_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_split_items: {
        Row: {
          amount: number
          applied_rule: Json | null
          created_at: string | null
          employee_id: string
          hours_worked: number | null
          id: string
          manually_edited: boolean | null
          role: string | null
          role_weight: number | null
          tip_split_id: string
        }
        Insert: {
          amount?: number
          applied_rule?: Json | null
          created_at?: string | null
          employee_id: string
          hours_worked?: number | null
          id?: string
          manually_edited?: boolean | null
          role?: string | null
          role_weight?: number | null
          tip_split_id: string
        }
        Update: {
          amount?: number
          applied_rule?: Json | null
          created_at?: string | null
          employee_id?: string
          hours_worked?: number | null
          id?: string
          manually_edited?: boolean | null
          role?: string | null
          role_weight?: number | null
          tip_split_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tip_split_items_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "active_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_items_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_items_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees_secure"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_items_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "inactive_employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tip_split_items_tip_split_id_fkey"
            columns: ["tip_split_id"]
            isOneToOne: false
            referencedRelation: "tip_splits"
            referencedColumns: ["id"]
          },
        ]
      }
      tip_splits: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string | null
          created_by: string | null
          id: string
          notes: string | null
          restaurant_id: string
          share_method: string | null
          split_date: string
          status: string
          tip_source: string | null
          total_amount: number
          updated_at: string | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string | null
          created_by?: string | null
          id?: string
          notes?: string | null
          restaurant_id: string
          share_method?: string | null
          split_date: string
          status?: string
          tip_source?: string | null
          total_amount?: number
          updated_at?: string | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string | null
          created_by?: string | null
          id?: string
          notes?: string | null
          restaurant_id?: string
          share_method?: string | null
          split_date?: string
          status?: string
          tip_source?: string | null
          total_amount?: number
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tip_splits_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_connections: {
        Row: {
          access_token_encrypted: string | null
          client_id: string
          client_secret_encrypted: string
          connection_status: string | null
          created_at: string
          employees_sync_status: string | null
          employees_synced_at: string | null
          id: string
          initial_sync_done: boolean | null
          is_active: boolean | null
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          restaurant_id: string
          rollup_source_watermark: string | null
          sync_cursor: number | null
          sync_page: number | null
          toast_restaurant_guid: string
          token_expires_at: string | null
          token_fetched_at: string | null
          updated_at: string
          webhook_active: boolean | null
          webhook_secret_encrypted: string | null
          webhook_subscription_guid: string | null
        }
        Insert: {
          access_token_encrypted?: string | null
          client_id: string
          client_secret_encrypted: string
          connection_status?: string | null
          created_at?: string
          employees_sync_status?: string | null
          employees_synced_at?: string | null
          id?: string
          initial_sync_done?: boolean | null
          is_active?: boolean | null
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          restaurant_id: string
          rollup_source_watermark?: string | null
          sync_cursor?: number | null
          sync_page?: number | null
          toast_restaurant_guid: string
          token_expires_at?: string | null
          token_fetched_at?: string | null
          updated_at?: string
          webhook_active?: boolean | null
          webhook_secret_encrypted?: string | null
          webhook_subscription_guid?: string | null
        }
        Update: {
          access_token_encrypted?: string | null
          client_id?: string
          client_secret_encrypted?: string
          connection_status?: string | null
          created_at?: string
          employees_sync_status?: string | null
          employees_synced_at?: string | null
          id?: string
          initial_sync_done?: boolean | null
          is_active?: boolean | null
          last_error?: string | null
          last_error_at?: string | null
          last_sync_time?: string | null
          restaurant_id?: string
          rollup_source_watermark?: string | null
          sync_cursor?: number | null
          sync_page?: number | null
          toast_restaurant_guid?: string
          token_expires_at?: string | null
          token_fetched_at?: string | null
          updated_at?: string
          webhook_active?: boolean | null
          webhook_secret_encrypted?: string | null
          webhook_subscription_guid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "toast_connections_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: true
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_employees: {
        Row: {
          deleted: boolean
          display_name: string | null
          restaurant_id: string
          synced_at: string
          toast_employee_guid: string
        }
        Insert: {
          deleted?: boolean
          display_name?: string | null
          restaurant_id: string
          synced_at?: string
          toast_employee_guid: string
        }
        Update: {
          deleted?: boolean
          display_name?: string | null
          restaurant_id?: string
          synced_at?: string
          toast_employee_guid?: string
        }
        Relationships: [
          {
            foreignKeyName: "toast_employees_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_menu_items: {
        Row: {
          category: string | null
          created_at: string
          description: string | null
          id: string
          is_active: boolean | null
          item_name: string
          price: number | null
          raw_json: Json | null
          restaurant_id: string
          synced_at: string
          toast_item_guid: string
          toast_restaurant_guid: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          item_name: string
          price?: number | null
          raw_json?: Json | null
          restaurant_id: string
          synced_at?: string
          toast_item_guid: string
          toast_restaurant_guid: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_active?: boolean | null
          item_name?: string
          price?: number | null
          raw_json?: Json | null
          restaurant_id?: string
          synced_at?: string
          toast_item_guid?: string
          toast_restaurant_guid?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "toast_menu_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_order_items: {
        Row: {
          created_at: string
          discount_amount: number | null
          id: string
          is_voided: boolean | null
          item_name: string
          menu_category: string | null
          modifiers: Json | null
          quantity: number
          raw_json: Json | null
          restaurant_id: string
          synced_at: string
          toast_item_guid: string
          toast_order_guid: string
          toast_order_id: string | null
          total_price: number | null
          unit_price: number | null
        }
        Insert: {
          created_at?: string
          discount_amount?: number | null
          id?: string
          is_voided?: boolean | null
          item_name: string
          menu_category?: string | null
          modifiers?: Json | null
          quantity?: number
          raw_json?: Json | null
          restaurant_id: string
          synced_at?: string
          toast_item_guid: string
          toast_order_guid: string
          toast_order_id?: string | null
          total_price?: number | null
          unit_price?: number | null
        }
        Update: {
          created_at?: string
          discount_amount?: number | null
          id?: string
          is_voided?: boolean | null
          item_name?: string
          menu_category?: string | null
          modifiers?: Json | null
          quantity?: number
          raw_json?: Json | null
          restaurant_id?: string
          synced_at?: string
          toast_item_guid?: string
          toast_order_guid?: string
          toast_order_id?: string | null
          total_price?: number | null
          unit_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "toast_order_items_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "toast_order_items_toast_order_id_fkey"
            columns: ["toast_order_id"]
            isOneToOne: false
            referencedRelation: "toast_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_orders: {
        Row: {
          created_at: string
          dining_option: string | null
          discount_amount: number | null
          id: string
          order_date: string
          order_number: string | null
          order_time: string | null
          order_voided: boolean | null
          payment_status: string | null
          raw_json: Json | null
          restaurant_id: string
          server_guid: string | null
          service_charge_amount: number | null
          subtotal_amount: number | null
          synced_at: string
          tax_amount: number | null
          tip_amount: number | null
          toast_order_guid: string
          toast_restaurant_guid: string
          total_amount: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          dining_option?: string | null
          discount_amount?: number | null
          id?: string
          order_date: string
          order_number?: string | null
          order_time?: string | null
          order_voided?: boolean | null
          payment_status?: string | null
          raw_json?: Json | null
          restaurant_id: string
          server_guid?: string | null
          service_charge_amount?: number | null
          subtotal_amount?: number | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          toast_order_guid: string
          toast_restaurant_guid: string
          total_amount?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          dining_option?: string | null
          discount_amount?: number | null
          id?: string
          order_date?: string
          order_number?: string | null
          order_time?: string | null
          order_voided?: boolean | null
          payment_status?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          server_guid?: string | null
          service_charge_amount?: number | null
          subtotal_amount?: number | null
          synced_at?: string
          tax_amount?: number | null
          tip_amount?: number | null
          toast_order_guid?: string
          toast_restaurant_guid?: string
          total_amount?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "toast_orders_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_payments: {
        Row: {
          amount: number
          created_at: string
          id: string
          payment_date: string | null
          payment_status: string | null
          payment_type: string | null
          raw_json: Json | null
          restaurant_id: string
          synced_at: string
          tip_amount: number | null
          toast_order_guid: string
          toast_payment_guid: string
        }
        Insert: {
          amount: number
          created_at?: string
          id?: string
          payment_date?: string | null
          payment_status?: string | null
          payment_type?: string | null
          raw_json?: Json | null
          restaurant_id: string
          synced_at?: string
          tip_amount?: number | null
          toast_order_guid: string
          toast_payment_guid: string
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          payment_date?: string | null
          payment_status?: string | null
          payment_type?: string | null
          raw_json?: Json | null
          restaurant_id?: string
          synced_at?: string
          tip_amount?: number | null
          toast_order_guid?: string
          toast_payment_guid?: string
        }
        Relationships: [
          {
            foreignKeyName: "toast_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      toast_webhook_events: {
        Row: {
          event_id: string
          event_type: string
          id: string
          processed_at: string
          raw_json: Json | null
          restaurant_id: string
        }
        Insert: {
          event_id: string
          event_type: string
          id?: string
          processed_at?: string
          raw_json?: Json | null
          restaurant_id: string
        }
        Update: {
          event_id?: string
          event_type?: string
          id?: string
          processed_at?: string
          raw_json?: Json | null
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "toast_webhook_events_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_categorization_rules: {
        Row: {
          apply_count: number
          category_id: string
          created_at: string
          id: string
          is_active: boolean
          last_applied_at: string | null
          match_type: string
          match_value: string
          priority: number
          restaurant_id: string
          rule_name: string
          updated_at: string
        }
        Insert: {
          apply_count?: number
          category_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_applied_at?: string | null
          match_type: string
          match_value: string
          priority?: number
          restaurant_id: string
          rule_name: string
          updated_at?: string
        }
        Update: {
          apply_count?: number
          category_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          last_applied_at?: string | null
          match_type?: string
          match_value?: string
          priority?: number
          restaurant_id?: string
          rule_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_categorization_rules_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_categorization_rules_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_reclassifications: {
        Row: {
          bank_transaction_id: string
          created_at: string
          created_by: string | null
          id: string
          new_category_id: string
          original_category_id: string | null
          original_journal_entry_id: string | null
          reason: string | null
          reclass_journal_entry_id: string
          restaurant_id: string
        }
        Insert: {
          bank_transaction_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          new_category_id: string
          original_category_id?: string | null
          original_journal_entry_id?: string | null
          reason?: string | null
          reclass_journal_entry_id: string
          restaurant_id: string
        }
        Update: {
          bank_transaction_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          new_category_id?: string
          original_category_id?: string | null
          original_journal_entry_id?: string | null
          reason?: string | null
          reclass_journal_entry_id?: string
          restaurant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_reclassifications_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_new_category_id_fkey"
            columns: ["new_category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_original_category_id_fkey"
            columns: ["original_category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_original_journal_entry_id_fkey"
            columns: ["original_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_original_journal_entry_id_fkey"
            columns: ["original_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_original_journal_entry_id_fkey"
            columns: ["original_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_original_journal_entry_id_fkey"
            columns: ["original_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_reclass_journal_entry_id_fkey"
            columns: ["reclass_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_reclass_journal_entry_id_fkey"
            columns: ["reclass_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_reclass_journal_entry_id_fkey"
            columns: ["reclass_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_reclass_journal_entry_id_fkey"
            columns: ["reclass_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_reclassifications_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      trial_emails_sent: {
        Row: {
          email_type: string
          id: string
          resend_message_id: string | null
          restaurant_id: string
          sent_at: string
          trial_day_at_send: number
          user_id: string
          variant: string
        }
        Insert: {
          email_type: string
          id?: string
          resend_message_id?: string | null
          restaurant_id: string
          sent_at?: string
          trial_day_at_send: number
          user_id: string
          variant: string
        }
        Update: {
          email_type?: string
          id?: string
          resend_message_id?: string | null
          restaurant_id?: string
          sent_at?: string
          trial_day_at_send?: number
          user_id?: string
          variant?: string
        }
        Relationships: [
          {
            foreignKeyName: "trial_emails_sent_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      unified_sales: {
        Row: {
          adjustment_type: string | null
          ai_confidence: string | null
          ai_reasoning: string | null
          all_rules_evaluated_at: string
          category_id: string | null
          created_at: string
          external_item_id: string | null
          external_order_id: string
          id: string
          is_categorized: boolean | null
          is_split: boolean | null
          item_name: string
          item_type: string | null
          parent_sale_id: string | null
          pos_category: string | null
          pos_system: string
          quantity: number
          raw_data: Json | null
          restaurant_id: string
          rules_evaluated_at: string
          sale_date: string
          sale_time: string | null
          sold_at: string | null
          suggested_category_id: string | null
          synced_at: string
          total_price: number | null
          unaccepted_by: string | null
          unit_price: number | null
          updated_at: string | null
        }
        Insert: {
          adjustment_type?: string | null
          ai_confidence?: string | null
          ai_reasoning?: string | null
          all_rules_evaluated_at?: string
          category_id?: string | null
          created_at?: string
          external_item_id?: string | null
          external_order_id: string
          id?: string
          is_categorized?: boolean | null
          is_split?: boolean | null
          item_name: string
          item_type?: string | null
          parent_sale_id?: string | null
          pos_category?: string | null
          pos_system: string
          quantity?: number
          raw_data?: Json | null
          restaurant_id: string
          rules_evaluated_at?: string
          sale_date: string
          sale_time?: string | null
          sold_at?: string | null
          suggested_category_id?: string | null
          synced_at?: string
          total_price?: number | null
          unaccepted_by?: string | null
          unit_price?: number | null
          updated_at?: string | null
        }
        Update: {
          adjustment_type?: string | null
          ai_confidence?: string | null
          ai_reasoning?: string | null
          all_rules_evaluated_at?: string
          category_id?: string | null
          created_at?: string
          external_item_id?: string | null
          external_order_id?: string
          id?: string
          is_categorized?: boolean | null
          is_split?: boolean | null
          item_name?: string
          item_type?: string | null
          parent_sale_id?: string | null
          pos_category?: string | null
          pos_system?: string
          quantity?: number
          raw_data?: Json | null
          restaurant_id?: string
          rules_evaluated_at?: string
          sale_date?: string
          sale_time?: string | null
          sold_at?: string | null
          suggested_category_id?: string | null
          synced_at?: string
          total_price?: number | null
          unaccepted_by?: string | null
          unit_price?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fk_parent_sale"
            columns: ["parent_sale_id"]
            isOneToOne: false
            referencedRelation: "unified_sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "unified_sales_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "unified_sales_parent_sale_id_fkey"
            columns: ["parent_sale_id"]
            isOneToOne: false
            referencedRelation: "unified_sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "unified_sales_suggested_category_id_fkey"
            columns: ["suggested_category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      unified_sales_splits: {
        Row: {
          amount: number
          category_id: string
          created_at: string
          description: string | null
          id: string
          sale_id: string
        }
        Insert: {
          amount: number
          category_id: string
          created_at?: string
          description?: string | null
          id?: string
          sale_id: string
        }
        Update: {
          amount?: number
          category_id?: string
          created_at?: string
          description?: string | null
          id?: string
          sale_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "unified_sales_splits_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "unified_sales_splits_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "unified_sales"
            referencedColumns: ["id"]
          },
        ]
      }
      unit_conversions: {
        Row: {
          created_at: string
          factor: number
          from_unit: Database["public"]["Enums"]["measurement_unit"]
          id: string
          to_unit: Database["public"]["Enums"]["measurement_unit"]
        }
        Insert: {
          created_at?: string
          factor: number
          from_unit: Database["public"]["Enums"]["measurement_unit"]
          id?: string
          to_unit: Database["public"]["Enums"]["measurement_unit"]
        }
        Update: {
          created_at?: string
          factor?: number
          from_unit?: Database["public"]["Enums"]["measurement_unit"]
          id?: string
          to_unit?: Database["public"]["Enums"]["measurement_unit"]
        }
        Relationships: []
      }
      user_restaurants: {
        Row: {
          created_at: string
          id: string
          restaurant_id: string
          role: string | null
          role_id: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          restaurant_id: string
          role?: string | null
          role_id?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          restaurant_id?: string
          role?: string | null
          role_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_restaurants_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_restaurants_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      web_push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          p256dh: string
          restaurant_id: string
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          p256dh: string
          restaurant_id: string
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          p256dh?: string
          restaurant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_push_subscriptions_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      active_asset_purchases: {
        Row: {
          account_id: string | null
          amount: number | null
          asset_id: string | null
          bank_transaction_id: string | null
          created_at: string | null
          disbursement_id: string | null
          id: string | null
          journal_entry_id: string | null
          restaurant_id: string | null
        }
        Insert: {
          account_id?: string | null
          amount?: number | null
          asset_id?: string | null
          bank_transaction_id?: string | null
          created_at?: string | null
          disbursement_id?: string | null
          id?: string | null
          journal_entry_id?: string | null
          restaurant_id?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number | null
          asset_id?: string | null
          bank_transaction_id?: string | null
          created_at?: string | null
          disbursement_id?: string | null
          id?: string | null
          journal_entry_id?: string | null
          restaurant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "asset_purchases_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_asset_id_fkey"
            columns: ["asset_id"]
            isOneToOne: false
            referencedRelation: "assets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_disbursement_id_fkey"
            columns: ["disbursement_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_disbursement_id_fkey"
            columns: ["disbursement_id"]
            isOneToOne: false
            referencedRelation: "loan_disbursements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "asset_purchases_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "asset_purchases_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      active_employees: {
        Row: {
          allocate_daily: boolean | null
          compensation_type: string | null
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivation_reason: string | null
          email: string | null
          hire_date: string | null
          hourly_rate: number | null
          id: string | null
          is_active: boolean | null
          last_active_date: string | null
          name: string | null
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string | null
          reactivated_at: string | null
          reactivated_by: string | null
          requires_time_punch: boolean | null
          restaurant_id: string | null
          salary_amount: number | null
          status: string | null
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        Insert: {
          allocate_daily?: boolean | null
          compensation_type?: string | null
          contractor_payment_amount?: number | null
          contractor_payment_interval?: string | null
          created_at?: string | null
          deactivated_at?: string | null
          deactivated_by?: string | null
          deactivation_reason?: string | null
          email?: string | null
          hire_date?: string | null
          hourly_rate?: number | null
          id?: string | null
          is_active?: boolean | null
          last_active_date?: string | null
          name?: string | null
          notes?: string | null
          pay_period_type?: string | null
          phone?: string | null
          position?: string | null
          reactivated_at?: string | null
          reactivated_by?: string | null
          requires_time_punch?: boolean | null
          restaurant_id?: string | null
          salary_amount?: number | null
          status?: string | null
          termination_date?: string | null
          tip_eligible?: boolean | null
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          allocate_daily?: boolean | null
          compensation_type?: string | null
          contractor_payment_amount?: number | null
          contractor_payment_interval?: string | null
          created_at?: string | null
          deactivated_at?: string | null
          deactivated_by?: string | null
          deactivation_reason?: string | null
          email?: string | null
          hire_date?: string | null
          hourly_rate?: number | null
          id?: string | null
          is_active?: boolean | null
          last_active_date?: string | null
          name?: string | null
          notes?: string | null
          pay_period_type?: string | null
          phone?: string | null
          position?: string | null
          reactivated_at?: string | null
          reactivated_by?: string | null
          requires_time_punch?: boolean | null
          restaurant_id?: string | null
          salary_amount?: number | null
          status?: string | null
          termination_date?: string | null
          tip_eligible?: boolean | null
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      active_loan_disbursements: {
        Row: {
          active_entry_id: string | null
          bank_transaction_id: string | null
          created_at: string | null
          description: string | null
          disbursement_date: string | null
          entry_date: string | null
          id: string | null
          journal_entry_id: string | null
          lines: Json | null
          loan_id: string | null
          principal_amount: number | null
          restaurant_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "loan_disbursements_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: true
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "loan_disbursements_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_disbursements_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      active_loan_payments: {
        Row: {
          active_entry_id: string | null
          amount: number | null
          bank_transaction_id: string | null
          created_at: string | null
          entry_date: string | null
          entry_description: string | null
          escrow: number | null
          fees: number | null
          id: string | null
          interest: number | null
          interest_months: number | null
          interest_through: string | null
          journal_entry_id: string | null
          loan_id: string | null
          parts: Json | null
          payment_date: string | null
          principal: number | null
          restaurant_id: string | null
          split_source: string | null
          statement_balance: number | null
          suggested_interest: number | null
        }
        Relationships: [
          {
            foreignKeyName: "loan_payments_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: true
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_disbursements"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "active_loan_payments"
            referencedColumns: ["active_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "bank_line_active_lines"
            referencedColumns: ["journal_entry_id"]
          },
          {
            foreignKeyName: "loan_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_loan_id_fkey"
            columns: ["loan_id"]
            isOneToOne: false
            referencedRelation: "loans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loan_payments_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_line_active_lines: {
        Row: {
          account_id: string | null
          bank_transaction_id: string | null
          entry_date: string | null
          journal_entry_id: string | null
          net_debit: number | null
          restaurant_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "journal_entries_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      employees_secure: {
        Row: {
          allocate_daily: boolean | null
          area: string | null
          compensation_type: string | null
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          daily_rate_amount: number | null
          daily_rate_reference_days: number | null
          daily_rate_reference_weekly: number | null
          date_of_birth: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivation_reason: string | null
          email: string | null
          employment_type: string | null
          exempt_changed_at: string | null
          exempt_changed_by: string | null
          hire_date: string | null
          hourly_rate: number | null
          id: string | null
          is_active: boolean | null
          is_exempt: boolean | null
          is_minor: boolean | null
          last_active_date: string | null
          name: string | null
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string | null
          reactivated_at: string | null
          reactivated_by: string | null
          requires_time_punch: boolean | null
          restaurant_id: string | null
          salary_amount: number | null
          status: string | null
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      inactive_employees: {
        Row: {
          allocate_daily: boolean | null
          compensation_type: string | null
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivated_by_email: string | null
          deactivation_reason: string | null
          email: string | null
          hire_date: string | null
          hourly_rate: number | null
          id: string | null
          is_active: boolean | null
          last_active_date: string | null
          name: string | null
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string | null
          reactivated_at: string | null
          reactivated_by: string | null
          reactivated_by_email: string | null
          requires_time_punch: boolean | null
          restaurant_id: string | null
          salary_amount: number | null
          status: string | null
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      loan_principal_changes: {
        Row: {
          amount: number | null
          bank_transaction_id: string | null
          change_date: string | null
          kind: string | null
          loan_id: string | null
        }
        Relationships: []
      }
      loan_principal_history: {
        Row: {
          amount: number | null
          change_date: string | null
          kind: string | null
          loan_id: string | null
        }
        Relationships: []
      }
      payroll_active_matches: {
        Row: {
          account_id: string | null
          amount: number | null
          bank_transaction_id: string | null
          created_at: string | null
          created_by: string | null
          entry_date: string | null
          kind: string | null
          payroll_import_id: string | null
          restaurant_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payroll_bank_matches_account_id_restaurant_id_fkey"
            columns: ["account_id", "restaurant_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id", "restaurant_id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_payroll_import_id_fkey"
            columns: ["payroll_import_id"]
            isOneToOne: false
            referencedRelation: "payroll_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_bank_matches_restaurant_id_fkey"
            columns: ["restaurant_id"]
            isOneToOne: false
            referencedRelation: "restaurants"
            referencedColumns: ["id"]
          },
        ]
      }
      pg_all_foreign_keys: {
        Row: {
          fk_columns: unknown[] | null
          fk_constraint_name: unknown
          fk_schema_name: unknown
          fk_table_name: unknown
          fk_table_oid: unknown
          is_deferrable: boolean | null
          is_deferred: boolean | null
          match_type: string | null
          on_delete: string | null
          on_update: string | null
          pk_columns: unknown[] | null
          pk_constraint_name: unknown
          pk_index_name: unknown
          pk_schema_name: unknown
          pk_table_name: unknown
          pk_table_oid: unknown
        }
        Relationships: []
      }
      tap_funky: {
        Row: {
          args: string | null
          is_definer: boolean | null
          is_strict: boolean | null
          is_visible: boolean | null
          kind: unknown
          langoid: unknown
          name: unknown
          oid: unknown
          owner: unknown
          returns: string | null
          returns_set: boolean | null
          schema: unknown
          volatility: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      _check_account_encryption_key: { Args: never; Returns: string }
      _cleanup: { Args: never; Returns: boolean }
      _contract_on: { Args: { "": string }; Returns: unknown }
      _currtest: { Args: never; Returns: number }
      _db_privs: { Args: never; Returns: unknown[] }
      _extensions: { Args: never; Returns: unknown[] }
      _focus_connection_is_due: {
        Args: { fc: Database["public"]["Tables"]["focus_connections"]["Row"] }
        Returns: boolean
      }
      _focus_is_fee_item: { Args: { p_name: string }; Returns: boolean }
      _focus_parse_local_time: { Args: { p_raw: string }; Returns: string }
      _focus_parse_local_ts: { Args: { p_raw: string }; Returns: string }
      _get: { Args: { "": string }; Returns: number }
      _get_latest: { Args: { "": string }; Returns: number[] }
      _get_note: { Args: { "": string }; Returns: string }
      _is_verbose: { Args: never; Returns: boolean }
      _post_card_deposit: {
        Args: { p_source: string; p_transaction_id: string }
        Returns: string
      }
      _post_pos_sales_day: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
          p_source: string
        }
        Returns: Json
      }
      _prokind: { Args: { p_oid: unknown }; Returns: unknown }
      _query: { Args: { "": string }; Returns: string }
      _refine_vol: { Args: { "": string }; Returns: string }
      _refresh_deposit_matches: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: undefined
      }
      _revel_connection_is_due: {
        Args: { rc: Database["public"]["Tables"]["revel_connections"]["Row"] }
        Returns: boolean
      }
      _sales_goal_local_today: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      _sync_focus_to_unified_sales_impl: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: number
      }
      _sync_focus_transactions_to_unified_sales_impl: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: number
      }
      _table_privs: { Args: never; Returns: unknown[] }
      _temptypes: { Args: { "": string }; Returns: string }
      _todo: { Args: never; Returns: string }
      accept_added_sales: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: Json
      }
      accept_bank_feed_change: {
        Args: {
          p_bank_transaction_id: string
          p_copy_id?: string
          p_new_amount: number
          p_new_status: string
          p_split_key?: string
        }
        Returns: Json
      }
      accept_bank_proposal: { Args: { p_proposal_id: string }; Returns: Json }
      accept_bank_transfer: {
        Args: {
          p_source?: string
          p_transaction_id_1: string
          p_transaction_id_2: string
        }
        Returns: Json
      }
      accept_my_invitation: {
        Args: { p_invitation_id: string }
        Returns: {
          accepted: boolean
          reason: string
          restaurant_id: string
          restaurant_name: string
        }[]
      }
      accept_rule_proposal: {
        Args: { p_auto_apply?: boolean; p_rule_proposal_id: string }
        Returns: string
      }
      accept_shift_trade: {
        Args: { p_accepting_employee_id: string; p_trade_id: string }
        Returns: Json
      }
      account_needs_person: {
        Args: { p_account_id: string; p_restaurant_id: string }
        Returns: boolean
      }
      add_auto_transfer_proposal: {
        Args: { p_line_id: string; p_other_id: string }
        Returns: string
      }
      add_sales_posting_account: {
        Args: { p_qualifier?: string; p_restaurant_id: string; p_role: string }
        Returns: string
      }
      advanced_product_search: {
        Args: {
          p_limit?: number
          p_restaurant_id: string
          p_search_term: string
          p_similarity_threshold?: number
        }
        Returns: {
          brand: string
          category: string
          combined_score: number
          current_stock: number
          id: string
          levenshtein_score: number
          match_type: string
          name: string
          receipt_item_names: string[]
          similarity_score: number
          sku: string
          uom_purchase: string
        }[]
      }
      aggregate_inventory_usage_to_daily_food_costs: {
        Args: { p_date: string; p_restaurant_id: string }
        Returns: undefined
      }
      aggregate_unified_sales_to_daily: {
        Args: { p_date: string; p_restaurant_id: string }
        Returns: undefined
      }
      apply_bank_feed_repair: {
        Args: {
          p_confirm?: boolean
          p_limit?: number
          p_preview_token: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      apply_bank_feed_updates: {
        Args: {
          p_connected_bank_id: string
          p_restaurant_id: string
          p_transactions: Json
        }
        Returns: Json
      }
      apply_bank_ledger_repair: {
        Args: {
          p_confirm?: boolean
          p_limit?: number
          p_preview_token: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      apply_reconciliation_adjustment: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      apply_rules_to_bank_transactions: {
        Args: {
          p_batch_limit?: number
          p_only_auto?: boolean
          p_restaurant_id: string
        }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      apply_rules_to_bank_transactions_internal: {
        Args: {
          p_batch_limit?: number
          p_restaurant_id: string
          p_skip_rebuild?: boolean
        }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      apply_rules_to_pos_sales: {
        Args: { p_batch_limit?: number; p_restaurant_id: string }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      apply_rules_to_pos_sales_internal: {
        Args: { p_batch_limit?: number; p_restaurant_id: string }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      apply_schedule_plan_template: {
        Args: {
          p_merge_mode?: string
          p_restaurant_id: string
          p_shifts: Json
          p_target_end: string
          p_target_start: string
        }
        Returns: Json
      }
      apply_transfer_clearing_repair: {
        Args: {
          p_confirm?: boolean
          p_limit?: number
          p_preview_token: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      apply_week_template_plan: {
        Args: {
          p_expected: Json
          p_mode: string
          p_operations: Json
          p_restaurant_id: string
          p_template_id: string
          p_week_start: string
        }
        Returns: Json
      }
      apply_week_template_plan_time_off_changed: {
        Args: {
          p_expected: Json
          p_restaurant_id: string
          p_week_start: string
        }
        Returns: boolean
      }
      approve_ledger_occurrence: {
        Args: {
          p_entry_date?: string
          p_occurrence_id: string
          p_version: number
        }
        Returns: Json
      }
      approve_open_shift_claim: {
        Args: { p_claim_id: string; p_reviewer_note?: string }
        Returns: Json
      }
      approve_pos_sales_day: {
        Args: {
          p_difference: number
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: Json
      }
      approve_shift_trade: {
        Args: {
          p_manager_note?: string
          p_manager_user_id: string
          p_override?: boolean
          p_trade_id: string
        }
        Returns: Json
      }
      archive_old_ai_chat_sessions: {
        Args: { p_restaurant_id: string; p_user_id: string }
        Returns: number
      }
      assert_accept_source: { Args: { p_source: string }; Returns: undefined }
      assert_line_can_transfer: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: undefined
      }
      assert_proposal_access: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      assert_repair_confirmed: {
        Args: { p_confirm: boolean; p_current: string; p_token: string }
        Returns: undefined
      }
      assert_rule_editor: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      assert_sales_access: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      assert_sales_write_access: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      asset_depreciation_window: {
        Args: { p_asset_id: string }
        Returns: Record<string, unknown>
      }
      asset_needs_disposal_entry: {
        Args: { p_asset: Database["public"]["Tables"]["assets"]["Row"] }
        Returns: boolean
      }
      assign_membership_role: {
        Args: { p_membership_id: string; p_role: string; p_role_id?: string }
        Returns: undefined
      }
      auto_bank_transfer_restaurants: {
        Args: never
        Returns: {
          restaurant_id: string
        }[]
      }
      auto_bank_transfers_gate_report: {
        Args: {
          p_mode: string
          p_restaurant_id: string
          p_window_end: string
          p_window_start: string
        }
        Returns: Json
      }
      auto_bank_transfers_health: { Args: { p_now: string }; Returns: boolean }
      auto_link_pending_outflows_internal: {
        Args: {
          p_batch_limit?: number
          p_restaurant_id: string
          p_skip_rebuild?: boolean
        }
        Returns: {
          candidate_count: number
          linked_count: number
        }[]
      }
      availability_noon_offset: {
        Args: { p_instant: string; p_tz: string }
        Returns: unknown
      }
      availability_shift_time: {
        Args: { p_offset: unknown; p_time: string }
        Returns: string
      }
      availability_write_token: {
        Args: {
          p_date: string
          p_day_of_week: number
          p_employee_id: string
          p_end: string
          p_end_utc?: string
          p_is_available: boolean
          p_kind: string
          p_note: string
          p_restaurant_id: string
          p_start: string
          p_start_utc?: string
        }
        Returns: string
      }
      backfill_employee_availability_local: { Args: never; Returns: number }
      backfill_user_restaurants_role_id: { Args: never; Returns: undefined }
      bank_entry_other_lines: {
        Args: {
          p_amount: number
          p_connected_bank_id: string
          p_entry_id: string
        }
        Returns: Json
      }
      bank_feed_apply_line: {
        Args: {
          p_copy_id?: string
          p_line_id: string
          p_mode: string
          p_stripe: Json
        }
        Returns: string
      }
      bank_feed_assert_review: {
        Args: {
          p_bank_transaction_id: string
          p_new_amount: number
          p_new_status: string
        }
        Returns: string
      }
      bank_feed_blocker: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
          p_step: string
        }
        Returns: {
          can_accept: boolean
          copy_id: string
          detail: string
          reason: string
        }[]
      }
      bank_feed_copies: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: {
          copy_id: string
          description: string
          entry_date: string
          unclear: boolean
          usable: boolean
        }[]
      }
      bank_feed_facts: { Args: { p_stripe: Json }; Returns: Json }
      bank_feed_hold: {
        Args: {
          p_amount: number
          p_detail: string
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
          p_reason: string
          p_status: Database["public"]["Enums"]["transaction_status_enum"]
          p_stripe: Json
        }
        Returns: undefined
      }
      bank_feed_is_copy_reason: { Args: { p_reason: string }; Returns: boolean }
      bank_feed_lock: {
        Args: { p_canceled_ids: string[]; p_ids: string[] }
        Returns: string[]
      }
      bank_feed_match: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: string
      }
      bank_feed_newest: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: Json
      }
      bank_feed_repair_rows: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_name: string
          bank_transaction_id: string
          copy_date: string
          copy_description: string
          description: string
          entry_date: string
          new_amount: number
          new_status: string
          old_status: string
          reason: string
          result: string
          row_key: string
        }[]
      }
      bank_feed_same_amount: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: {
          connected_bank_id: string
          day: string
          description: string
          excluded_reason: string
          id: string
          is_void: boolean
        }[]
      }
      bank_feed_split_key: {
        Args: { p_bank_transaction_id: string }
        Returns: string
      }
      bank_feed_step: {
        Args: {
          p_amount: number
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
          p_status: Database["public"]["Enums"]["transaction_status_enum"]
        }
        Returns: string
      }
      bank_feed_swap: {
        Args: {
          p_copy_id: string
          p_line_id: string
          p_source: string
          p_stripe: Json
        }
        Returns: undefined
      }
      bank_feed_void_reason: { Args: never; Returns: string }
      bank_ledger_account_type: {
        Args: { p_connected_bank_id: string }
        Returns: string
      }
      bank_ledger_repair_rows: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_transaction_id: string
          connected_bank_id: string
          description: string
          entry_date: string
          from_account_id: string
          journal_entry_id: string
          line_id: string
          status: string
          to_account_id: string
        }[]
      }
      bank_line_can_auto_transfer: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      bank_line_has_category: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      bank_line_is_unread: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      bank_line_waits_for_deposit: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      bank_open_expense_matches: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          expense_id: string
          is_exact: boolean
          issue_date: string
          line_id: string
          vendor_name: string
        }[]
      }
      bank_prior_ledger_accounts: {
        Args: { p_connected_bank_id: string }
        Returns: string[]
      }
      bank_reauth_cohort_a_candidates: {
        Args: never
        Returns: {
          account_mask: string
          connected_bank_id: string
          deactivated_at: string
          elapsed_days: number
          institution_name: string
          restaurant_id: string
          restaurant_name: string
          restaurant_timezone: string
          sent_stages: string[]
        }[]
      }
      bank_reauth_cohort_b_recovered: {
        Args: never
        Returns: {
          account_mask: string
          connected_bank_id: string
          data_current_through: string
          deactivated_at: string
          institution_name: string
          restaurant_id: string
          restaurant_name: string
          restaurant_timezone: string
        }[]
      }
      bank_reauth_notice_recipients: {
        Args: { p_restaurant_id: string; p_roles: string[] }
        Returns: {
          email: string
          full_name: string
          role: string
          user_id: string
        }[]
      }
      bank_row_label: {
        Args: { p_bank: Database["public"]["Tables"]["connected_banks"]["Row"] }
        Returns: string
      }
      bank_row_upload_count: {
        Args: { p_connected_bank_id: string; p_restaurant_id: string }
        Returns: number
      }
      bank_rows_of_account: {
        Args: { p_connected_bank_id: string }
        Returns: string[]
      }
      bank_splits_match: {
        Args: { p_split_lines: Json; p_transaction_id: string }
        Returns: boolean
      }
      bank_text_names_transfer: { Args: { p_text: string }; Returns: boolean }
      bank_txn_entry_day: {
        Args: { p_ts: string; p_tz: string }
        Returns: string
      }
      bank_txn_fingerprint: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: string
      }
      bank_txn_is_free: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      bank_txn_is_open: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      bank_txn_rule_input: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: Json
      }
      bank_txn_state: {
        Args: {
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: Json
      }
      bank_vendor_key: {
        Args: { p_description: string; p_merchant_name: string }
        Returns: string
      }
      banks_synced_after: {
        Args: {
          p_in: Database["public"]["Tables"]["bank_transactions"]["Row"]
          p_out: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      build_pos_sales_day_lines: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
          p_segment_id?: string
        }
        Returns: Json
      }
      builtin_role_id_for: { Args: { p_role: string }; Returns: string }
      bulk_categorize_bank_transactions: {
        Args: {
          p_category_id: string
          p_restaurant_id: string
          p_skip_rebuild?: boolean
          p_source?: string
          p_transaction_ids: string[]
        }
        Returns: Json
      }
      bulk_delete_bank_transactions: {
        Args: { p_restaurant_id: string; p_transaction_ids: string[] }
        Returns: Json
      }
      bulk_process_historical_sales: {
        Args: {
          p_after_created_at?: string
          p_after_id?: string
          p_after_sale_date?: string
          p_batch_size?: number
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: Json
      }
      bulk_set_employee_availability: {
        Args: {
          p_availability: Json
          p_employee_ids: string[]
          p_restaurant_id: string
        }
        Returns: {
          employees_updated: number
          rows_inserted: number
        }[]
      }
      calculate_asset_depreciation: {
        Args: {
          p_asset_id: string
          p_period_end: string
          p_period_start: string
        }
        Returns: {
          depreciation_amount: number
          is_fully_depreciated: boolean
          monthly_depreciation: number
          months_in_period: number
          net_book_value: number
          new_accumulated: number
        }[]
      }
      calculate_daily_pnl: {
        Args: { p_date: string; p_restaurant_id: string }
        Returns: string
      }
      calculate_gs1_check_digit: { Args: { base13: string }; Returns: string }
      calculate_inventory_impact_for_product: {
        Args: {
          p_product_id: string
          p_recipe_quantity: number
          p_recipe_unit: string
          p_restaurant_id: string
        }
        Returns: number
      }
      calculate_square_daily_pnl: {
        Args: { p_restaurant_id: string; p_service_date: string }
        Returns: string
      }
      calculate_worked_hours: {
        Args: {
          p_employee_id: string
          p_end_date: string
          p_start_date: string
        }
        Returns: {
          break_hours: number
          regular_hours: number
          total_hours: number
        }[]
      }
      caller_is_kiosk_service_account: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      caller_may_invite: {
        Args: { p_restaurant_id: string; p_role: string }
        Returns: boolean
      }
      can_invite_custom_role: { Args: { p_inviter: string }; Returns: boolean }
      can_run_schedule_actions: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      can_use_books: { Args: { p_restaurant_id: string }; Returns: boolean }
      cancel_bank_reconciliation: {
        Args: { p_reconciliation_id: string }
        Returns: undefined
      }
      cancel_shift_trade: {
        Args: { p_employee_id: string; p_trade_id: string }
        Returns: Json
      }
      card_deposit_amounts: { Args: { p_lines: Json }; Returns: Json }
      card_deposit_is_frozen: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      card_deposit_is_ours: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      card_deposit_lines: { Args: { p_transaction_id: string }; Returns: Json }
      card_deposit_parts_now: {
        Args: {
          p_parts: Json
          p_pos_source: string
          p_restaurant_id: string
          p_rule: Json
        }
        Returns: Json
      }
      card_deposit_plan: {
        Args: { p_source: string; p_transaction_id: string }
        Returns: Json
      }
      card_deposit_set_by_rule: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      categorization_rules_watermark: {
        Args: {
          p_only_auto?: boolean
          p_restaurant_id: string
          p_scope: string
        }
        Returns: string
      }
      categorize_bank_transaction:
        | {
            Args: {
              p_category_id: string
              p_description?: string
              p_normalized_payee?: string
              p_supplier_id?: string
              p_transaction_id: string
            }
            Returns: Json
          }
        | {
            Args: {
              p_category_id: string
              p_restaurant_id: string
              p_transaction_id: string
            }
            Returns: Json
          }
      categorize_bank_transaction_split: {
        Args: {
          p_restaurant_id: string
          p_splits: Json
          p_transaction_id: string
        }
        Returns: Json
      }
      categorize_pos_sale: {
        Args: { p_category_id: string; p_sale_id: string }
        Returns: undefined
      }
      check_availability_conflict: {
        Args: {
          p_employee_id: string
          p_end_time: string
          p_restaurant_id: string
          p_start_time: string
        }
        Returns: {
          available_end: string
          available_end_local: string
          available_start: string
          available_start_local: string
          conflict_type: string
          has_conflict: boolean
          message: string
        }[]
      }
      check_reconciliation_boundary: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      check_sale_already_processed: {
        Args: {
          p_external_order_id?: string
          p_pos_item_name: string
          p_quantity_sold: number
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: boolean
      }
      check_timeoff_conflict: {
        Args: {
          p_employee_id: string
          p_end_time: string
          p_start_time: string
        }
        Returns: {
          end_date: string
          has_conflict: boolean
          start_date: string
          status: string
          time_off_id: string
        }[]
      }
      claim_check_numbers_for_account: {
        Args: { p_account_id: string; p_count?: number }
        Returns: number
      }
      claim_focus_sync_batch: {
        Args: { p_limit?: number }
        Returns: {
          api_key: string | null
          api_secret_encrypted: string | null
          check_rule_from: string
          connection_status: string
          consecutive_failures: number
          created_at: string
          db_catalog: string | null
          db_server: string | null
          environment: string
          id: string
          initial_sync_done: boolean
          is_active: boolean
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          mid: string | null
          next_attempt_at: string | null
          owner_backfill_cursor: number
          owner_backfill_done: boolean
          password_encrypted: string | null
          report_base_url: string | null
          report_path: string | null
          report_user_id: string | null
          restaurant_id: string
          revenue_center: string | null
          store_id: string
          sync_cursor: number
          sync_interval_minutes: number
          timezone: string
          updated_at: string
          username: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "focus_connections"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_open_shift: {
        Args: {
          p_employee_id: string
          p_restaurant_id: string
          p_shift_date: string
          p_template_id: string
        }
        Returns: Json
      }
      claim_punch_reminder: {
        Args: {
          p_employee_id: string
          p_kind: string
          p_now: string
          p_shift_id: string
        }
        Returns: {
          employee_email: string
          employee_name: string
          employee_user_id: string
          end_time: string
          has_old_open_punch: boolean
          id: string
          mode: string
          restaurant_name: string
          start_time: string
          timezone: string
        }[]
      }
      claim_revel_sync_batch: {
        Args: { p_limit?: number }
        Returns: {
          api_key_encrypted: string | null
          api_secret_encrypted: string | null
          connection_status: string
          consecutive_failures: number
          created_at: string
          establishment_id: string
          id: string
          initial_sync_done: boolean
          is_active: boolean
          last_error: string | null
          last_error_at: string | null
          last_sync_time: string | null
          next_attempt_at: string | null
          restaurant_id: string
          revel_instance: string
          sync_cursor: string | null
          sync_interval_minutes: number
          sync_page: number | null
          updated_at: string
          webhook_active: boolean
        }[]
        SetofOptions: {
          from: "*"
          to: "revel_connections"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_schedule_notifications: {
        Args: {
          p_change_log_id?: string
          p_from: string
          p_publication_id?: string
          p_restaurant_id: string
          p_source: string
          p_to: string
        }
        Returns: {
          attempt: number
          change_log_ids: string[]
          employee_id: string
          notification_id: string
          reclaimed: boolean
        }[]
      }
      claim_shift_trade_reminder: {
        Args: { p_stage: string; p_trade_id: string }
        Returns: boolean
      }
      cleanup_expired_invitations: { Args: never; Returns: undefined }
      cleanup_old_audit_logs: { Args: never; Returns: undefined }
      cleanup_rate_limit_logs: { Args: never; Returns: undefined }
      clear_bank_line_for_transfer: {
        Args: { p_source?: string; p_transaction_id: string }
        Returns: string[]
      }
      clear_bank_transfers: {
        Args: {
          p_line_ids?: string[]
          p_mode: string
          p_restaurant_id: string
        }
        Returns: {
          amount: number
          entry_day: string
          inflow_id: string
          outflow_id: string
        }[]
      }
      clear_check_bank_account_secrets: {
        Args: { p_id: string }
        Returns: undefined
      }
      clear_old_reconciled_marks: {
        Args: {
          p_confirm?: boolean
          p_preview_token: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      close_fiscal_month: {
        Args: {
          p_include_earlier?: boolean
          p_month: string
          p_reasons?: Json
          p_restaurant_id: string
        }
        Returns: Json
      }
      col_is_null:
        | {
            Args: {
              column_name: unknown
              description?: string
              table_name: unknown
            }
            Returns: string
          }
        | {
            Args: {
              column_name: unknown
              description?: string
              schema_name: unknown
              table_name: unknown
            }
            Returns: string
          }
      col_not_null:
        | {
            Args: {
              column_name: unknown
              description?: string
              table_name: unknown
            }
            Returns: string
          }
        | {
            Args: {
              column_name: unknown
              description?: string
              schema_name: unknown
              table_name: unknown
            }
            Returns: string
          }
      commission_item_key: { Args: { p_name: string }; Returns: string }
      complete_production_run: {
        Args: {
          p_actual_yield: number
          p_actual_yield_unit: Database["public"]["Enums"]["measurement_unit"]
          p_ingredients?: Json
          p_run_id: string
        }
        Returns: {
          actual_total_cost: number | null
          actual_yield: number | null
          actual_yield_unit:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          completed_at: string | null
          cost_per_unit: number | null
          created_at: string
          created_by: string | null
          expected_total_cost: number | null
          id: string
          notes: string | null
          prep_recipe_id: string
          prepared_by: string | null
          restaurant_id: string
          scheduled_for: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["production_run_status"]
          target_yield: number | null
          target_yield_unit:
            | Database["public"]["Enums"]["measurement_unit"]
            | null
          updated_at: string
          variance_percent: number | null
        }
        SetofOptions: {
          from: "*"
          to: "production_runs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      compute_account_balance: {
        Args: { p_account_id: string; p_as_of_date?: string }
        Returns: number
      }
      compute_transaction_fingerprint: {
        Args: {
          p_amount: number
          p_description: string
          p_transaction_date: string
        }
        Returns: string
      }
      confirm_card_deposit_match: {
        Args: { p_restaurant_id: string; p_transaction_id: string }
        Returns: string
      }
      confirm_pending_outflow_match: {
        Args: {
          p_bank_transaction_id: string
          p_confirm_amount?: boolean
          p_pending_outflow_id: string
          p_source?: string
        }
        Returns: Json
      }
      copy_role_to_restaurants: {
        Args: { p_role_id: string; p_target_restaurant_ids: string[] }
        Returns: Json
      }
      copy_week_shifts: {
        Args: {
          p_restaurant_id: string
          p_shifts: Json
          p_target_end: string
          p_target_start: string
        }
        Returns: Json
      }
      count_assets_due: { Args: { p_restaurant_id: string }; Returns: number }
      count_bank_lines_with_wrong_restaurant: { Args: never; Returns: number }
      count_bank_transactions_for_review: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      count_deposits_in_sales_accounts: {
        Args: { p_restaurant_id: string; p_start_date: string }
        Returns: {
          deposit_count: number
          deposit_total: number
        }[]
      }
      create_expense_from_receipt: {
        Args: {
          p_amount: number
          p_category_id: string
          p_issue_date: string
          p_payment_method: string
          p_receipt_id: string
          p_reference_number: string
          p_vendor_name: string
        }
        Returns: string
      }
      create_manual_journal_entry: {
        Args: {
          p_auto_reverse?: boolean
          p_dry_run?: boolean
          p_entry_date: string
          p_entry_kind?: string
          p_lines: Json
          p_memo: string
          p_request_id: string
          p_restaurant_id: string
          p_source?: string
        }
        Returns: Json
      }
      create_one_sided_transfer: {
        Args: {
          p_counter_bank_id: string
          p_ignore_other_side?: boolean
          p_transaction_id: string
        }
        Returns: Json
      }
      create_restaurant_with_owner: {
        Args: {
          restaurant_address?: string
          restaurant_cuisine_type?: string
          restaurant_name: string
          restaurant_phone?: string
          restaurant_timezone?: string
        }
        Returns: string
      }
      create_shift_trade_for_employee: {
        Args: {
          p_offered_by_employee_id: string
          p_offered_shift_id: string
          p_reason?: string
          p_restaurant_id: string
          p_target_employee_id?: string
        }
        Returns: string
      }
      create_tax_package: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: string
      }
      daitch_mokotoff: { Args: { "": string }; Returns: string[] }
      deactivate_employee: {
        Args: {
          p_deactivated_by: string
          p_employee_id: string
          p_reason?: string
          p_remove_from_future_shifts?: boolean
          p_termination_date?: string
        }
        Returns: {
          allocate_daily: boolean | null
          area: string | null
          compensation_type: string
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          daily_rate_amount: number | null
          daily_rate_reference_days: number | null
          daily_rate_reference_weekly: number | null
          date_of_birth: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivation_reason: string | null
          email: string | null
          employment_type: string
          exempt_changed_at: string | null
          exempt_changed_by: string | null
          hire_date: string | null
          hourly_rate: number
          id: string
          is_active: boolean
          is_exempt: boolean
          last_active_date: string | null
          name: string
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string
          reactivated_at: string | null
          reactivated_by: string | null
          requires_time_punch: boolean | null
          restaurant_id: string
          salary_amount: number | null
          status: string
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "employees"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      default_pos_tender_kind: { Args: { p_name: string }; Returns: string }
      delete_bank_transaction: {
        Args: { p_restaurant_id: string; p_transaction_id: string }
        Returns: Json
      }
      delete_connected_bank_data: {
        Args: { p_connected_bank_id: string; p_limit?: number }
        Returns: Json
      }
      delete_payroll_department: {
        Args: { p_name: string; p_restaurant_id: string }
        Returns: undefined
      }
      delete_schedule_plan_template: {
        Args: { p_restaurant_id: string; p_template_id: string }
        Returns: undefined
      }
      delete_shift_series: {
        Args: {
          p_from_time?: string
          p_include_locked?: boolean
          p_parent_id: string
          p_restaurant_id: string
          p_scope: string
        }
        Returns: {
          deleted_count: number
          locked_count: number
        }[]
      }
      deposit_match_business_days_after: {
        Args: { p_date: string; p_days: number }
        Returns: string
      }
      deposit_match_dispatch: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_source: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_expected: {
        Args: {
          p_config: Json
          p_end: string
          p_pos_source: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          is_linked: boolean
          parts: Json
          row_count: number
        }[]
      }
      deposit_match_lag_window_end: {
        Args: { p_date: string; p_days: number }
        Returns: string
      }
      deposit_match_lag_window_start: {
        Args: { p_date: string; p_days: number }
        Returns: string
      }
      deposit_match_link_is_same_tenant: {
        Args: {
          p_bank_transaction_id: string
          p_item_id: string
          p_restaurant_id: string
        }
        Returns: boolean
      }
      deposit_match_lock_key: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      deposit_match_require_nonempty_array: {
        Args: { p_config: Json; p_fn: string; p_key: string }
        Returns: string[]
      }
      deposit_match_source_clover: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_source_focus: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_source_revel: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_source_shift4: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_source_square: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_match_source_toast: {
        Args: {
          p_config: Json
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          business_date: string
          expected_amount: number
          row_count: number
        }[]
      }
      deposit_open_days: {
        Args: { p_transaction_id: string }
        Returns: {
          days: number
          gap: number
          item_id: string
        }[]
      }
      deposit_suggested_rule: {
        Args: { p_transaction_id: string }
        Returns: string
      }
      diag:
        | {
            Args: { msg: unknown }
            Returns: {
              error: true
            } & "Could not choose the best candidate function between: public.diag(msg => text), public.diag(msg => anyelement). Try renaming the parameters or the function itself in the database so function overloading can be resolved"
          }
        | {
            Args: { msg: string }
            Returns: {
              error: true
            } & "Could not choose the best candidate function between: public.diag(msg => text), public.diag(msg => anyelement). Try renaming the parameters or the function itself in the database so function overloading can be resolved"
          }
      diag_test_name: { Args: { "": string }; Returns: string }
      disconnect_integration: {
        Args: {
          p_integration: string
          p_reason?: string
          p_reason_text?: string
          p_restaurant_id: string
        }
        Returns: string
      }
      dismiss_bank_feed_change: {
        Args: {
          p_bank_transaction_id: string
          p_new_amount: number
          p_new_status: string
          p_undo?: boolean
        }
        Returns: undefined
      }
      dismiss_duplicate_bank_lines: {
        Args: { p_transaction_ids: string[] }
        Returns: Json
      }
      dismiss_rule_proposal: {
        Args: { p_rule_proposal_id: string }
        Returns: undefined
      }
      dispatch_bank_reauth_notices: { Args: never; Returns: number }
      dispatch_punch_reminders: { Args: never; Returns: number }
      dispatch_shift_trade_reminders: { Args: never; Returns: number }
      dmetaphone: { Args: { "": string }; Returns: string }
      dmetaphone_alt: { Args: { "": string }; Returns: string }
      do_tap:
        | { Args: { "": string }; Returns: string[] }
        | { Args: never; Returns: string[] }
      drain_categorization_backlog: { Args: never; Returns: number }
      effective_subscription_status: {
        Args: { p_status: string; p_trial_ends_at: string }
        Returns: string
      }
      employee_activity_lock_key: {
        Args: { p_employee_id: string }
        Returns: number
      }
      exclude_bank_transaction: {
        Args: { p_reason?: string; p_transaction_id: string }
        Returns: Json
      }
      expire_stale_shift_trades: { Args: never; Returns: number }
      fail:
        | { Args: never; Returns: string }
        | { Args: { "": string }; Returns: string }
      feature_gate: {
        Args: { p_evidence?: Json; p_key: string; p_step: string }
        Returns: Json
      }
      feature_release_mode: {
        Args: { p_key: string; p_restaurant_id: string }
        Returns: string
      }
      find_matching_rules_for_bank_transaction: {
        Args: { p_restaurant_id: string; p_transaction: Json }
        Returns: {
          category_id: string
          is_split_rule: boolean
          priority: number
          rule_id: string
          rule_name: string
          split_categories: Json
          supplier_id: string
        }[]
      }
      find_matching_rules_for_pos_sale: {
        Args: { p_only_auto?: boolean; p_restaurant_id: string; p_sale: Json }
        Returns: {
          category_id: string
          is_split_rule: boolean
          priority: number
          rule_id: string
          rule_name: string
          split_categories: Json
        }[]
      }
      find_payroll_import: {
        Args: { p_payroll: Json; p_restaurant_id: string }
        Returns: string
      }
      find_product_by_gtin: {
        Args: { p_restaurant_id: string; p_scanned_gtin: string }
        Returns: {
          cost_per_unit: number
          current_stock: number
          gtin: string
          id: string
          name: string
        }[]
      }
      find_waiting_transfer: {
        Args: {
          p_any_date?: boolean
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: string
      }
      findfuncs: { Args: { "": string }; Returns: string[] }
      finish: { Args: { exception_on_failure?: boolean }; Returns: string[] }
      finish_bank_reconciliation: {
        Args: { p_reconciliation_id: string }
        Returns: Json
      }
      finish_punch_reminder: {
        Args: { p_id: string; p_outcome: string }
        Returns: boolean
      }
      focus_check_statuses: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          business_date: string
          order_id: string
          status: string
        }[]
      }
      focus_due_sync_count: { Args: never; Returns: number }
      focus_has_no_close_times: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      focus_http_request: {
        Args: {
          p_body?: string
          p_headers?: Json
          p_method?: string
          p_url: string
        }
        Returns: Json
      }
      focus_refresh_check_status: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: undefined
      }
      focus_slug: { Args: { p_text: string }; Returns: string }
      follow_feature_for_all: { Args: { p_key: string }; Returns: undefined }
      fulltext_product_search: {
        Args: {
          p_limit?: number
          p_restaurant_id: string
          p_search_term: string
        }
        Returns: {
          brand: string
          category: string
          current_stock: number
          id: string
          match_type: string
          name: string
          receipt_item_names: string[]
          similarity_score: number
          sku: string
          uom_purchase: string
        }[]
      }
      generate_po_number: { Args: { p_restaurant_id: string }; Returns: string }
      get_account_subtypes: { Args: never; Returns: Json }
      get_accounting_attention: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      get_accounting_setup: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      get_accumulated_depreciation_purchases: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          account_name: string
          amount: number
          description: string
          is_split: boolean
          split_id: string
          suggested_account_id: string
          suggested_account_name: string
          transaction_date: string
          transaction_id: string
        }[]
      }
      get_adjusted_trial_balance: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          account_subtype: string
          account_type: string
          adjustment_credit: number
          adjustment_debit: number
          after_credit: number
          after_debit: number
          before_credit: number
          before_debit: number
          is_active: boolean
          line_order: number
          line_type: string
        }[]
      }
      get_ai_categorization_context: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: Json
      }
      get_amortization_schedules: {
        Args: { p_restaurant_id: string }
        Returns: {
          credit_account_id: string
          debit_account_id: string
          kind: string
          last_month: string
          last_posted_month: string
          loan_id: string
          months: number
          name: string
          notes: string
          posted_amount: number
          posted_months: number
          remaining_amount: number
          schedule_id: string
          start_month: string
          total_amount: number
        }[]
      }
      get_asset_disposal_entries: {
        Args: { p_asset_id: string }
        Returns: {
          credit: number
          description: string
          entry_date: string
          entry_number: string
          journal_entry_id: string
        }[]
      }
      get_asset_ledger_status: {
        Args: { p_restaurant_id: string }
        Returns: {
          asset_account_id: string
          asset_id: string
          asset_name: string
          linked_amount: number
          purchase_cost: number
          purchase_date: string
        }[]
      }
      get_asset_register: {
        Args: { p_as_of?: string; p_restaurant_id: string }
        Returns: {
          accumulated_depreciation: number
          asset_account_id: string
          asset_id: string
          asset_name: string
          category: string
          cost: number
          disposal_date: string
          disposal_proceeds: number
          in_service_date: string
          is_disposed: boolean
          needs_disposal_entry: boolean
          net_value: number
          purchase_date: string
          quantity: number
          salvage_value: number
          useful_life_months: number
        }[]
      }
      get_auto_transfer_setting: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      get_balance_sheet: {
        Args: { p_as_of: string; p_restaurant_id: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          amount: number
          is_active: boolean
          line_key: string
          line_order: number
          line_type: string
          section: string
        }[]
      }
      get_bank_feed_changes: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: Json
      }
      get_bank_ledger_links: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_code: string
          account_kind: string
          account_mask: string
          account_name: string
          account_type: string
          bank_status: string
          connected_bank_id: string
          institution_name: string
          ledger_account_id: string
          shares_account_with: string
          upload_count: number
        }[]
      }
      get_bank_reconciliation: {
        Args: { p_reconciliation_id: string }
        Returns: Json
      }
      get_bank_spending_by_category: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
          p_statuses?: string[]
        }
        Returns: {
          category_id: string
          category_name: string
          spend: number
          tx_count: number
        }[]
      }
      get_bank_transaction_summary: {
        Args: {
          p_bank_account_id?: string
          p_end_date: string
          p_min_inflow?: number
          p_restaurant_id: string
          p_start_date: string
          p_statuses?: string[]
        }
        Returns: {
          avg_inflow: number
          floored_inflow: number
          inflow: number
          inflow_count: number
          max_inflow: number
          net: number
          outflow: number
          outflow_count: number
          tx_count: number
        }[]
      }
      get_bank_transactions_daily: {
        Args: {
          p_bank_account_id?: string
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          day: string
          inflow: number
          net: number
          outflow: number
        }[]
      }
      get_card_deposits_to_check: {
        Args: { p_restaurant_id: string }
        Returns: {
          action: string
          amount: number
          bank_transaction_id: string
          before_start_amount: number
          description: string
          detail: string
          entry_day: string
          expected_amount: number
          is_waiting: boolean
          posted_amount: number
          reason: string
          total_count: number
        }[]
      }
      get_cash_flow_metrics: {
        Args: {
          p_bank_account_id?: string
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: Json
      }
      get_cash_flow_statement: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          amount: number
          is_active: boolean
          line_key: string
          line_order: number
          line_type: string
          section: string
        }[]
      }
      get_check_bank_account_secrets: {
        Args: { p_id: string }
        Returns: {
          account_number: string
          routing_number: string
        }[]
      }
      get_close_checklist: {
        Args: {
          p_include_earlier?: boolean
          p_month: string
          p_restaurant_id: string
        }
        Returns: {
          can_waive: boolean
          check_key: string
          count: number
          detail: string
          period_start: string
          status: string
        }[]
      }
      get_close_months: {
        Args: { p_restaurant_id: string }
        Returns: {
          closed_at: string
          is_closed: boolean
          period_start: string
        }[]
      }
      get_commission_lines: {
        Args: {
          p_end: string
          p_preview_rules?: Json
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      get_current_employee_id: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      get_daily_sales_totals: {
        Args: {
          p_date_from: string
          p_date_to: string
          p_restaurant_id: string
        }
        Returns: {
          line_item_count: number
          order_count: number
          sale_date: string
          total_revenue: number
          transaction_count: number
        }[]
      }
      get_deposit_match_report: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: Json
      }
      get_deposits_categorized_as_sales: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          account_name: string
          amount: number
          bank_transaction_id: string
          description: string
          entry_day: string
          match_status: string
          row_key: string
          total_count: number
        }[]
      }
      get_effective_subscription_tier: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      get_employee_punch_status: {
        Args: { p_employee_id: string }
        Returns: {
          is_clocked_in: boolean
          last_punch_time: string
          last_punch_type: string
          on_break: boolean
        }[]
      }
      get_expense_health_metrics: {
        Args: {
          p_bank_account_id?: string
          p_end_date: string
          p_fee_patterns: string[]
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          food_cost: number
          labor_cost: number
          processing_fees: number
          revenue: number
          total_outflows: number
          uncategorized_spend: number
        }[]
      }
      get_financial_statements: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: Json
      }
      get_focus_repeated_checks: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          check_ids: string[]
          closed_at_local: string
          day_count: number
          extra_total: number
          first_day: string
          is_lost: boolean
          last_day: string
          opened_at_local: string
          total: number
        }[]
      }
      get_franchise_export: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: Json
      }
      get_general_ledger: {
        Args: {
          p_account_id?: string
          p_account_ids?: string[]
          p_end: string
          p_limit?: number
          p_offset?: number
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          credit: number
          debit: number
          description: string
          entry_date: string
          entry_kind: string
          entry_number: string
          entry_source: string
          journal_entry_id: string
          line_id: string
          reference_id: string
          reference_type: string
          running_balance: number
          segment_id: string
          total_count: number
        }[]
      }
      get_hourly_sales_pattern: {
        Args: {
          p_end_date: string
          p_interval_minutes?: number
          p_restaurant_id: string
          p_start_date: string
          p_view?: string
        }
        Returns: Json
      }
      get_income_statement: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          amount: number
          is_active: boolean
          line_key: string
          line_order: number
          line_type: string
          section: string
        }[]
      }
      get_income_statement_accounts: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          amount_sign: number
          is_active: boolean
          line_order: number
          section: string
        }[]
      }
      get_income_statement_by_segment: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          amount: number
          column_order: number
          column_type: string
          direct_amount: number
          is_active: boolean
          line_key: string
          line_order: number
          line_type: string
          section: string
          segment_id: string
          segment_name: string
          shared_amount: number
        }[]
      }
      get_income_statement_by_segment_json: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: Json
      }
      get_inventory_usage_by_day: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          day: string
          food_cost: number
        }[]
      }
      get_inventory_usage_by_month: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          food_cost: number
          period: string
        }[]
      }
      get_inventory_valuation: {
        Args: { p_restaurant_id: string }
        Returns: {
          item_count: number
          low_stock_count: number
          total_value: number
        }[]
      }
      get_item_sales: {
        Args: {
          p_end_date: string
          p_filters: string[]
          p_group_by: string
          p_include_employee: boolean
          p_include_modifiers: boolean
          p_limit: number
          p_offset: number
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: Json
      }
      get_journal_expense_total: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: number
      }
      get_labor_sales_analytics: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
          p_time_zone?: string
        }
        Returns: Json
      }
      get_ledger_account: {
        Args: {
          p_qualifier?: string
          p_required?: boolean
          p_restaurant_id: string
          p_role: string
        }
        Returns: string
      }
      get_ledger_check: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          issue: string
          journal_entry_id: string
        }[]
      }
      get_ledger_expense_health: {
        Args: {
          p_connected_bank_id?: string
          p_end: string
          p_fee_patterns: string[]
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      get_ledger_history: {
        Args: {
          p_before_id?: number
          p_entity_id?: string
          p_limit?: number
          p_restaurant_id: string
        }
        Returns: {
          actor_name: string
          created_at: string
          entity_id: string
          entity_type: string
          entry_number: string
          event_type: string
          id: number
          new_values: Json
          old_values: Json
          reason: string
          source: string
        }[]
      }
      get_loan_activity: {
        Args: { p_loan_id: string }
        Returns: {
          activity_date: string
          activity_id: string
          amount: number
          balance: number
          description: string
          escrow: number
          fees: number
          has_bank_line: boolean
          interest: number
          journal_entry_id: string
          kind: string
          principal: number
          split_source: string
        }[]
      }
      get_loan_payment_candidates: {
        Args: { p_restaurant_id: string }
        Returns: {
          balance_before: number
          description: string
          has_escrow_account: boolean
          has_fee_account: boolean
          interest: number
          interest_from: string
          interest_months: number
          lender: string
          loan_id: string
          payment_amount: number
          payment_date: string
          principal: number
          transaction_id: string
          unassigned: number
        }[]
      }
      get_loans: {
        Args: { p_as_of?: string; p_restaurant_id: string }
        Returns: {
          annual_rate_pct: number
          bank_text: string
          drawn: number
          escrow_account_id: string
          fee_account_id: string
          interest_account_id: string
          interest_method: string
          interest_paid: number
          last_payment_date: string
          ledger_balance: number
          lender: string
          liability_account_id: string
          loan_id: string
          loans_on_account: number
          notes: string
          opening_date: string
          opening_principal: number
          payment_amount: number
          principal_balance: number
          principal_paid: number
          start_date: string
          statement_balance: number
          statement_date: string
          statement_difference: number
          status: string
        }[]
      }
      get_monthly_entries: {
        Args: {
          p_from_month?: string
          p_restaurant_id: string
          p_through_month?: string
        }
        Returns: {
          amount: number
          entry_month: string
          item_id: string
          item_name: string
          item_type: string
          message: string
          status: string
        }[]
      }
      get_monthly_entry_summary: {
        Args: { p_restaurant_id: string }
        Returns: {
          closed_count: number
          due_count: number
          entry_month: string
          item_count: number
          not_ready_count: number
          total_amount: number
        }[]
      }
      get_monthly_sales_metrics: {
        Args: {
          p_date_from: string
          p_date_to: string
          p_restaurant_id: string
        }
        Returns: {
          discounts: number
          gross_revenue: number
          other_liabilities: number
          period: string
          refunds: number
          sales_tax: number
          tips: number
        }[]
      }
      get_my_pending_invitations: {
        Args: never
        Returns: {
          expires_at: string
          invitation_id: string
          restaurant_name: string
          role: string
        }[]
      }
      get_my_trade_pickup_findings: {
        Args: { p_trade_ids: string[] }
        Returns: {
          findings: Json
          trade_id: string
        }[]
      }
      get_old_pending_bank_lines: {
        Args: { p_days?: number; p_restaurant_id?: string }
        Returns: {
          bank_name: string
          connected_bank_id: string
          held_count: number
          line_count: number
          newest_date: string
          oldest_date: string
          restaurant_id: string
          restaurant_name: string
          total_amount: number
        }[]
      }
      get_old_reconciled_marks: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          is_categorized: boolean
          preview_token: string
          total_count: number
        }[]
      }
      get_open_bank_transfers: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_name: string
          bank_transaction_id: string
          description: string
          entry_date: string
          other_bank_id: string
          other_bank_name: string
          other_side_id: string
        }[]
      }
      get_open_shifts: {
        Args: {
          p_restaurant_id: string
          p_week_end: string
          p_week_start: string
        }
        Returns: {
          area: string
          assigned_count: number
          capacity: number
          end_time: string
          open_spots: number
          pending_claims: number
          position: string
          shift_date: string
          start_time: string
          template_id: string
          template_name: string
        }[]
      }
      get_opening_balance_overlap: {
        Args: { p_opening_date: string; p_restaurant_id: string }
        Returns: Json
      }
      get_owner_restaurant_count: {
        Args: { p_user_id?: string }
        Returns: number
      }
      get_pass_through_totals: {
        Args: {
          p_date_from: string
          p_date_to: string
          p_restaurant_id: string
        }
        Returns: {
          adjustment_type: string
          total_amount: number
          transaction_count: number
        }[]
      }
      get_payroll_accrual: {
        Args: { p_month: string; p_restaurant_id: string }
        Returns: Json
      }
      get_payroll_departments: {
        Args: { p_restaurant_id: string }
        Returns: {
          is_private: boolean
          name: string
          wages_account_id: string
        }[]
      }
      get_last_payroll_provider: {
        Args: { p_restaurant_id: string }
        Returns: {
          provider: string
          provider_name: string
        }[]
      }
      get_payroll_imports: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          check_date: string
          deductions: number
          deductions_open: number
          id: string
          matches: Json
          net_pay: number
          net_pay_open: number
          paper_checks: number
          paper_checks_open: number
          period_end: string
          period_start: string
          provider: string
          provider_name: string
          run_type: string
          taxes: number
          taxes_open: number
        }[]
      }
      get_pos_tender_names: {
        Args: { p_restaurant_id: string }
        Returns: {
          is_default: boolean
          kind: string
          pos_source: string
          tender_name: string
        }[]
      }
      get_pos_tips_by_date: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          pos_source: string
          tip_date: string
          total_amount_cents: number
          transaction_count: number
        }[]
      }
      get_possible_duplicate_bank_lines: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          amount: number
          bank_name: string
          bank_transaction_id: string
          description: string
          entry_date: string
          group_key: string
          is_categorized: boolean
          source: string
        }[]
      }
      get_product_cost_per_recipe_unit: {
        Args: { product_id: string }
        Returns: number
      }
      get_punch_reminder_candidates: {
        Args: {
          p_after_due_at?: string
          p_after_kind?: string
          p_after_shift_id?: string
          p_limit: number
          p_now: string
        }
        Returns: {
          due_at: string
          employee_email: string
          employee_id: string
          employee_name: string
          employee_user_id: string
          end_time: string
          has_old_open_punch: boolean
          kind: string
          mode: string
          restaurant_id: string
          restaurant_name: string
          shift_id: string
          start_time: string
          timezone: string
        }[]
      }
      get_punch_reminder_managers: {
        Args: { p_employee_id: string; p_restaurant_id: string }
        Returns: {
          email: string
          user_id: string
        }[]
      }
      get_recipe_sales_stats: {
        Args: { p_restaurant_id: string }
        Returns: {
          avg_sale_price: number
          item_name: string
        }[]
      }
      get_reconciliation_accounts: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          account_mask: string
          account_name: string
          connected_bank_id: string
          in_progress_id: string
          institution_name: string
          is_card: boolean
          last_end_balance: number
          last_statement_date: string
          problem: string
        }[]
      }
      get_reconciliation_changes: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          balance_effect: number
          cleared_amount: number
          current_amount: number
          description: string
          entry_date: string
          problem: string
          reconciliation_id: string
          statement_date: string
        }[]
      }
      get_returning_guest_trends: {
        Args: {
          p_campaign_start: string
          p_restaurant_id: string
          p_weeks?: number
        }
        Returns: Json
      }
      get_revenue_by_account: {
        Args: {
          p_date_from: string
          p_date_to: string
          p_restaurant_id: string
        }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          account_subtype: string
          account_type: string
          is_categorized: boolean
          total_amount: number
          transaction_count: number
        }[]
      }
      get_sales_by_category: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          category_id: string
          category_name: string
          item_count: number
          revenue: number
        }[]
      }
      get_sales_goal_item_options: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      get_sales_goal_progress: {
        Args: { p_periods?: number; p_restaurant_id: string }
        Returns: Json
      }
      get_sales_posting_sources: {
        Args: { p_restaurant_id: string }
        Returns: {
          days: number
          is_on: boolean
          pos_source: string
          shared_days: number
        }[]
      }
      get_sales_tax_differences: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          day: string
          difference: number
          ledger_tax: number
          register_tax: number
        }[]
      }
      get_sales_tax_report: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          amount: number
          is_available: boolean
          line_key: string
          line_order: number
          note: string
          pos_system: string
          side: string
        }[]
      }
      get_sales_trends: {
        Args: {
          p_end_date?: string
          p_restaurant_id: string
          p_start_date?: string
          p_time_zone?: string
        }
        Returns: Json
      }
      get_schedule_pending_notifications: {
        Args: {
          p_from?: string
          p_limit?: number
          p_restaurant_id: string
          p_to?: string
        }
        Returns: {
          change_log_id: string
          change_type: string
          changed_at: string
          changed_by: string
          employee_id: string
          employee_name: string
          notification_id: string
          shift_after: Json
          shift_before: Json
          shift_date: string
          shift_id: string
          state: string
        }[]
      }
      get_schedule_week_change_log: {
        Args: {
          p_from: string
          p_limit?: number
          p_restaurant_id: string
          p_to: string
        }
        Returns: {
          change_log_id: string
          change_type: string
          changed_at: string
          changed_by: string
          changed_by_name: string
          employee_id: string
          employee_name: string
          notifications: Json
          notified_at: string
          pending_employees: Json
          reason: string
          shift_after: Json
          shift_before: Json
          shift_id: string
          tracked: boolean
        }[]
      }
      get_segment_bank_accounts: {
        Args: { p_restaurant_id: string }
        Returns: {
          connected_bank_id: string
          is_connected: boolean
          is_set: boolean
          label: string
          line_count: number
          money_in_only: boolean
          segment_id: string
        }[]
      }
      get_segment_cost_candidates: {
        Args: { p_limit?: number; p_restaurant_id: string; p_search?: string }
        Returns: {
          can_edit: boolean
          is_set: boolean
          label: string
          line_count: number
          money_in: number
          money_out: number
          segment_id: string
          source: string
          source_key: string
          suggested_segment_id: string
        }[]
      }
      get_segment_export: {
        Args: {
          p_end: string
          p_layout_id?: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          account_id: string
          amount: number
          code: string
          column_order: number
          column_type: string
          direct_amount: number
          label: string
          line_key: string
          row_order: number
          row_type: string
          segment_id: string
          segment_name: string
        }[]
      }
      get_segment_export_json: {
        Args: {
          p_end: string
          p_layout_id?: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      get_segment_pos_candidates: {
        Args: {
          p_days?: number
          p_limit?: number
          p_restaurant_id: string
          p_search?: string
        }
        Returns: {
          is_set: boolean
          label: string
          match_type: string
          match_value: string
          pos_category: string
          sale_count: number
          segment_id: string
        }[]
      }
      get_segment_register_items: {
        Args: {
          p_limit?: number
          p_pos_system?: string
          p_restaurant_id: string
          p_search?: string
        }
        Returns: {
          applies_to: string
          example_items: string[]
          has_all_choice: boolean
          is_set: boolean
          label: string
          match_type: string
          match_value: string
          pos_category: string
          sale_count: number
          segment_id: string
        }[]
      }
      get_segment_registers: {
        Args: { p_restaurant_id: string }
        Returns: {
          exception_count: number
          is_in_books: boolean
          is_set: boolean
          pos_system: string
          sale_count: number
          segment_id: string
        }[]
      }
      get_shared_statement_uploads: {
        Args: { p_restaurant_id: string }
        Returns: {
          bank_name: string
          file_name: string
          line_count: number
          upload_id: string
        }[]
      }
      get_shift_conflicts: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          conflict_type: string
          message: string
          shift_id: string
          source: string
          status: string
        }[]
      }
      get_shift_protection_settings: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      get_shift_series_info: {
        Args: { p_parent_id: string; p_restaurant_id: string }
        Returns: {
          locked_count: number
          series_count: number
        }[]
      }
      get_shift_trade_reminder_audience: {
        Args: { p_trade_id: string }
        Returns: {
          user_id: string
        }[]
      }
      get_shift_trade_reminder_candidates: {
        Args: {
          p_after_stage?: string
          p_after_start?: string
          p_after_trade?: string
          p_limit: number
          p_now: string
        }
        Returns: {
          end_time: string
          is_published: boolean
          offered_by_name: string
          position: string
          restaurant_id: string
          restaurant_name: string
          restaurant_timezone: string
          shift_trade_id: string
          stage: string
          start_time: string
        }[]
      }
      get_shift_trade_unclaimed_recipients: {
        Args: { p_trade_id: string }
        Returns: {
          email: string
          kind: string
          user_id: string
        }[]
      }
      get_slot_conflicts: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          conflicts: Json
          employee_id: string
          has_recurring_availability: boolean
        }[]
      }
      get_tax_line_report: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          account_type: string
          credit_balance: number
          debit_balance: number
          line_order: number
          line_type: string
          note: string
          tax_form: string
          tax_line: string
        }[]
      }
      get_tax_package_changes: {
        Args: { p_package_id: string }
        Returns: number
      }
      get_timeoff_coverage_impact: {
        Args: { p_request_id: string }
        Returns: Json
      }
      get_timeoff_day_counts: {
        Args: {
          p_employee_id: string
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          approved_count: number
          day: string
        }[]
      }
      get_toast_refund_differences: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          booked_amount: number
          payment_amount: number
          payment_date: string
          problem: string
          refund_amount: number
          refund_status: string
          toast_payment_guid: string
        }[]
      }
      get_top_sold_items: {
        Args: {
          p_end_date: string
          p_limit?: number
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: {
          item_name: string
          quantity: number
          revenue: number
          sale_count: number
        }[]
      }
      get_trade_pickup_refusals: {
        Args: { p_per_trade?: number; p_trade_ids: string[] }
        Returns: {
          attempts: number
          employee_id: string
          employee_name: string
          reasons: Json
          trade_id: string
          updated_at: string
        }[]
      }
      get_transaction_segments: {
        Args: { p_restaurant_id: string; p_transaction_ids: string[] }
        Returns: {
          account_id: string
          account_name: string
          amount: number
          is_user_choice: boolean
          segment_id: string
          segment_name: string
          transaction_id: string
        }[]
      }
      get_trial_balance: {
        Args: { p_as_of: string; p_restaurant_id: string }
        Returns: {
          account_code: string
          account_id: string
          account_name: string
          account_subtype: string
          account_type: string
          credit_balance: number
          debit_balance: number
          is_active: boolean
        }[]
      }
      get_uncategorized_bank_summary: {
        Args: {
          p_connected_bank_id?: string
          p_end: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          inflow: number
          outflow: number
          total_amount: number
          txn_count: number
        }[]
      }
      get_uncovered_bank_patterns: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          amount_range: string
          category_code: string
          category_name: string
          date_range: string
          description: string
          merchant_name: string
          normalized_payee: string
          occurrence_count: number
          typical_amount: number
        }[]
      }
      get_uncovered_pos_patterns: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          category_code: string
          category_name: string
          date_range: string
          item_name: string
          occurrence_count: number
          pos_category: string
          typical_price: number
        }[]
      }
      get_unified_sales_grouped_by_item: {
        Args: {
          p_categorization_filter?: string
          p_end_date?: string
          p_recipe_filter?: string
          p_restaurant_id: string
          p_search_term?: string
          p_sort_by?: string
          p_sort_direction?: string
          p_start_date?: string
        }
        Returns: {
          item_name: string
          sale_count: number
          total_quantity: number
          total_revenue: number
        }[]
      }
      get_unified_sales_totals: {
        Args: {
          p_end_date?: string
          p_restaurant_id: string
          p_search_term?: string
          p_start_date?: string
        }
        Returns: {
          collected_at_pos: number
          discounts: number
          pass_through_amount: number
          pending_review_count: number
          revenue: number
          total_count: number
          uncategorized_count: number
          unique_items: number
          voids: number
        }[]
      }
      get_unmapped_sale_item_names: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          item_name: string
        }[]
      }
      get_users_by_ids: {
        Args: { user_ids: string[] }
        Returns: {
          email: string
          full_name: string
          id: string
        }[]
      }
      get_volume_discount_percent: {
        Args: { p_location_count: number }
        Returns: number
      }
      has_subscription_feature: {
        Args: { p_feature: string; p_restaurant_id: string }
        Returns: boolean
      }
      has_unique: { Args: { "": string }; Returns: string }
      hash_invitation_token: { Args: { token: string }; Returns: string }
      hour_exception_shift_flag: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: string
      }
      import_payroll: {
        Args: {
          p_dry_run?: boolean
          p_expected_revision?: number
          p_new_import_id?: string
          p_payroll: Json
          p_restaurant_id: string
        }
        Returns: Json
      }
      in_todo: { Args: never; Returns: boolean }
      integration_alert_recipients: {
        Args: { p_restaurant_id: string }
        Returns: {
          email: string
          full_name: string
          role: string
          user_id: string
        }[]
      }
      invitable_roles: { Args: { p_inviter: string }; Returns: string[] }
      inviter_may_invite: {
        Args: { p_inviter: string; p_restaurant_id: string; p_role: string }
        Returns: boolean
      }
      is_accumulated_account: {
        Args: {
          p_account: Database["public"]["Tables"]["chart_of_accounts"]["Row"]
        }
        Returns: boolean
      }
      is_current_user_employee: {
        Args: { p_employee_id: string }
        Returns: boolean
      }
      is_delivery_markup_item: { Args: { p_name: string }; Returns: boolean }
      is_driver_tip_item: { Args: { p_name: string }; Returns: boolean }
      is_empty: { Args: { "": string }; Returns: string }
      is_gift_card_item: { Args: { p_name: string }; Returns: boolean }
      is_gift_redemption_account: {
        Args: { p_name: string; p_type: string }
        Returns: boolean
      }
      is_restaurant_owner: {
        Args: { p_restaurant_id: string; p_user_id: string }
        Returns: boolean
      }
      is_server_call: { Args: never; Returns: boolean }
      isnt_empty: { Args: { "": string }; Returns: string }
      join_bank_transfer: {
        Args: { p_other_id: string; p_waiting_id: string }
        Returns: undefined
      }
      join_waiting_transfer: {
        Args: {
          p_line: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: undefined
      }
      keep_posted_deposit_links: {
        Args: { p_items: string[]; p_rule_id: string }
        Returns: string[]
      }
      last_complete_sales_day: { Args: { p_timezone: string }; Returns: string }
      ledger_account_can_be_proposed: {
        Args: { p_account_id: string; p_restaurant_id: string }
        Returns: boolean
      }
      ledger_account_for_bank: {
        Args: { p_connected_bank_id: string }
        Returns: string
      }
      ledger_account_is_loan: {
        Args: { p_account_id: string }
        Returns: boolean
      }
      ledger_account_needs_person: {
        Args: { p_account_id: string }
        Returns: boolean
      }
      ledger_active_entry: {
        Args: {
          p_reference_id: string
          p_reference_key: string
          p_reference_type: string
          p_restaurant_id: string
        }
        Returns: string
      }
      ledger_assert_access: {
        Args: { p_capability?: string; p_restaurant_id: string }
        Returns: undefined
      }
      ledger_assert_amounts: { Args: { p_lines: Json }; Returns: undefined }
      ledger_assert_cash_account: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      ledger_assert_open_date: {
        Args: { p_date: string; p_restaurant_id: string }
        Returns: undefined
      }
      ledger_assert_owner: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      ledger_assert_report: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: undefined
      }
      ledger_assert_signed_in_owner: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      ledger_auto_months_due: {
        Args: never
        Returns: {
          entry_month: string
          restaurant_id: string
        }[]
      }
      ledger_automation_blocked: {
        Args: { p_account_id: string; p_reference_type: string }
        Returns: boolean
      }
      ledger_bank_entry_missing: {
        Args: { p_transaction_id: string }
        Returns: boolean
      }
      ledger_bank_line_accounts: {
        Args: { p_transaction_ids: string[] }
        Returns: string[]
      }
      ledger_bank_line_entries: {
        Args: {
          p_restaurant_id: string
          p_transaction_id: string
          p_transfer_pair_id?: string
        }
        Returns: {
          entry_date: string
          entry_id: string
          reference_type: string
        }[]
      }
      ledger_cash_accounts: {
        Args: { p_restaurant_id: string }
        Returns: string[]
      }
      ledger_cash_flow_section: {
        Args: { p_override: string; p_subtype: string; p_type: string }
        Returns: string
      }
      ledger_category_lines: {
        Args: {
          p_amount: number
          p_parts: Json
          p_restaurant_id: string
          p_rule_id?: string
          p_transaction_id?: string
        }
        Returns: Json
      }
      ledger_check_account: {
        Args: {
          p_account_id: string
          p_job: string
          p_restaurant_id: string
          p_types: string[]
        }
        Returns: undefined
      }
      ledger_check_entry: { Args: { p_entry_id: string }; Returns: undefined }
      ledger_close_check_depreciation: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          check_key: string
          count: number
          detail: string
          status: string
        }[]
      }
      ledger_close_check_payroll: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          check_key: string
          count: number
          detail: string
          status: string
        }[]
      }
      ledger_close_check_reconciliations: {
        Args: {
          p_broken: string[]
          p_end: string
          p_lines: Json
          p_restaurant_id: string
          p_start: string
        }
        Returns: {
          can_waive: boolean
          check_key: string
          count: number
          detail: string
          status: string
        }[]
      }
      ledger_close_check_uncategorized: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          check_key: string
          count: number
          detail: string
          status: string
        }[]
      }
      ledger_close_checks: {
        Args: { p_months: string[]; p_restaurant_id: string }
        Returns: {
          can_waive: boolean
          check_key: string
          count: number
          detail: string
          item_order: number
          period_start: string
          status: string
        }[]
      }
      ledger_default_export_layout: { Args: never; Returns: Json }
      ledger_dry_run_entry: {
        Args: { p_entry_date: string; p_lines: Json; p_restaurant_id: string }
        Returns: undefined
      }
      ledger_entry_has_lines: {
        Args: { p_entry_id: string; p_lines: Json }
        Returns: boolean
      }
      ledger_entry_is_clean: { Args: { p_entry_id: string }; Returns: boolean }
      ledger_entry_is_reconciled: {
        Args: { p_entry_id: string }
        Returns: boolean
      }
      ledger_expected_parts: {
        Args: { p_transaction_id: string }
        Returns: Json
      }
      ledger_export_layout_error: {
        Args: { p_definition: Json }
        Returns: string
      }
      ledger_fiscal_year_start: {
        Args: { p_date: string; p_restaurant_id: string }
        Returns: string
      }
      ledger_income_section: {
        Args: { p_override: string; p_subtype: string; p_type: string }
        Returns: string
      }
      ledger_income_total_sections: {
        Args: never
        Returns: {
          line_key: string
          sections: string[]
          use_effect: boolean
        }[]
      }
      ledger_is_same_posting: {
        Args: {
          p_entry: Database["public"]["Tables"]["journal_entries"]["Row"]
          p_line: Database["public"]["Tables"]["journal_entry_lines"]["Row"]
        }
        Returns: boolean
      }
      ledger_is_uuid_list: { Args: { p_list: Json }; Returns: boolean }
      ledger_keep_split_brands: {
        Args: { p_parts: Json; p_transaction_id: string }
        Returns: Json
      }
      ledger_last_complete_month: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      ledger_local_today: { Args: { p_restaurant_id: string }; Returns: string }
      ledger_lock_bank_lines: {
        Args: { p_transaction_ids: string[] }
        Returns: undefined
      }
      ledger_lock_editable_bank_line: {
        Args: { p_restaurant_id: string; p_transaction_id: string }
        Returns: {
          ai_confidence: string | null
          ai_reasoning: string | null
          amount: number
          automation_hold: boolean
          category_id: string | null
          connected_bank_id: string
          created_at: string
          currency: string
          description: string
          duplicate_dismissed_at: string | null
          excluded_reason: string | null
          expense_invoice_upload_id: string | null
          id: string
          inventory_transaction_id: string | null
          is_categorized: boolean
          is_reconciled: boolean
          is_split: boolean
          is_transfer: boolean
          match_confidence: number | null
          matched_at: string | null
          matched_by: string | null
          merchant_name: string | null
          normalized_payee: string | null
          notes: string | null
          posted_date: string | null
          raw_data: Json | null
          receipt_id: string | null
          reconciled_at: string | null
          reconciled_by: string | null
          restaurant_id: string
          rules_evaluated_at: string
          source: string | null
          statement_upload_id: string | null
          status: Database["public"]["Enums"]["transaction_status_enum"]
          stripe_transaction_id: string
          suggested_category_id: string | null
          suggested_payee: string | null
          supplier_id: string | null
          transaction_date: string
          transaction_type: string | null
          transfer_check_pending: boolean
          transfer_counter_bank_id: string | null
          transfer_pair_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "bank_transactions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      ledger_lock_occurrence: {
        Args: { p_occurrence_id: string; p_version: number }
        Returns: {
          created_at: string
          description: string
          entry_date: string
          id: string
          journal_entry_id: string | null
          lines: Json
          reason: string | null
          reference_id: string
          reference_key: string
          reference_type: string
          restaurant_id: string
          source: string
          status: string
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "ledger_occurrences"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      ledger_lock_periods: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      ledger_lock_reference: {
        Args: {
          p_reference_id: string
          p_reference_key: string
          p_reference_type: string
          p_restaurant_id: string
        }
        Returns: undefined
      }
      ledger_lock_transfers: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      ledger_open_monthly_items: {
        Args: { p_restaurant_id: string; p_through_month: string }
        Returns: {
          amount: number
          entry_month: string
          item_id: string
          item_name: string
          item_type: string
          message: string
          status: string
        }[]
      }
      ledger_open_months: {
        Args: {
          p_from: string
          p_last: string
          p_posted: string[]
          p_posted_amount: number
          p_through: string
          p_total: number
        }
        Returns: {
          amount: number
          entry_month: string
        }[]
      }
      ledger_open_months_before: {
        Args: { p_month: string; p_restaurant_id: string }
        Returns: string[]
      }
      ledger_opposite_lines: { Args: { p_lines: Json }; Returns: Json }
      ledger_post_month: {
        Args: {
          p_entry_date?: string
          p_items?: string[]
          p_month: string
          p_restaurant_id: string
        }
        Returns: {
          amount: number
          entry_month: string
          item_id: string
          item_name: string
          item_type: string
          journal_entry_id: string
          message: string
          status: string
        }[]
      }
      ledger_post_occurrence_row: {
        Args: { p_occurrence_id: string; p_skip_rebuild: boolean }
        Returns: Json
      }
      ledger_refresh_balances: {
        Args: { p_account_ids: string[] }
        Returns: undefined
      }
      ledger_repair_plan: {
        Args: { p_restaurant_id: string; p_rows: Json }
        Returns: {
          action: string
          active_entries: string[]
          bank_transaction_id: string
          entry_date: string
          issues: string[]
          journal_entry_id: string
          lines: Json
        }[]
      }
      ledger_repost_segments: {
        Args: { p_reason: string; p_transaction_id: string }
        Returns: Json
      }
      ledger_reverse_bank_entry: {
        Args: {
          p_entry_id: string
          p_free_lines?: boolean
          p_reason: string
          p_skip_rebuild: boolean
          p_source: string
        }
        Returns: string
      }
      ledger_reverse_bank_lines: {
        Args: {
          p_reason: string
          p_skip_rebuild?: boolean
          p_source?: string
          p_transaction_ids: string[]
        }
        Returns: number
      }
      ledger_reverse_legacy_entry: {
        Args: {
          p_entry_id: string
          p_reason: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: string
      }
      ledger_rule_parts: {
        Args: { p_amount: number; p_rule: Json }
        Returns: Json
      }
      ledger_segment_changes: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          entry_id: string
          new_lines: Json
          state: string
          transaction_id: string
        }[]
      }
      ledger_segment_plan: {
        Args: { p_restaurant_id: string; p_transaction_id: string }
        Returns: {
          can_post: boolean
          entry_id: string
          needs_change: boolean
          new_lines: Json
        }[]
      }
      ledger_set_bank_category: {
        Args: {
          p_category_id: string
          p_description: string
          p_rule_id?: string
          p_skip_rebuild: boolean
          p_source: string
          p_transaction_id: string
        }
        Returns: Json
      }
      ledger_set_bank_line_parts: {
        Args: { p_parts: Json; p_transaction_id: string }
        Returns: undefined
      }
      ledger_set_bank_split: {
        Args: {
          p_parts: Json
          p_rule_id?: string
          p_skip_rebuild: boolean
          p_source: string
          p_transaction_id: string
        }
        Returns: string
      }
      ledger_split_closed_periods: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: undefined
      }
      ledger_spread_amount: {
        Args: {
          p_months: number
          p_posted_amount: number
          p_posted_months: number
          p_total: number
        }
        Returns: number
      }
      ledger_uncategorized_days: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: string[]
      }
      link_bank_ledger_account: {
        Args: {
          p_account_id?: string
          p_connected_bank_id: string
          p_new_account_kind?: string
          p_new_account_name?: string
        }
        Returns: Json
      }
      link_employee_to_user: {
        Args: { p_employee_id: string; p_user_id: string }
        Returns: {
          employee_email: string
          employee_name: string
          message: string
          success: boolean
        }[]
      }
      link_invited_employee: {
        Args: {
          p_email?: string
          p_employee_id?: string
          p_restaurant_id: string
          p_user_id: string
        }
        Returns: {
          employee_id: string
          linked: boolean
          reason: string
        }[]
      }
      list_commission_item_candidates: {
        Args: { p_restaurant_id: string; p_search?: string; p_since: string }
        Returns: Json
      }
      list_pos_logins: {
        Args: {
          p_item_names?: string[]
          p_restaurant_id: string
          p_since: string
          p_today?: string
        }
        Returns: Json
      }
      lives_ok: { Args: { "": string }; Returns: string }
      loan_year_fraction: {
        Args: { p_from: string; p_method: string; p_to: string }
        Returns: number
      }
      lock_feature_modes: { Args: { p_key: string }; Returns: undefined }
      lock_proposal_partner: {
        Args: {
          p_proposal: Database["public"]["Tables"]["bank_transaction_proposals"]["Row"]
        }
        Returns: undefined
      }
      log_ledger_event: {
        Args: {
          p_entity_id: string
          p_entity_type: string
          p_event_type: string
          p_new_values?: Json
          p_old_values?: Json
          p_reason?: string
          p_restaurant_id: string
          p_source?: string
        }
        Returns: undefined
      }
      log_security_event: {
        Args: {
          p_details?: Json
          p_event_type: string
          p_restaurant_id?: string
          p_severity?: string
        }
        Returns: undefined
      }
      manager_cancel_shift_trade: {
        Args: { p_manager_note?: string; p_trade_id: string }
        Returns: Json
      }
      mark_as_transfer: {
        Args: { p_transaction_id_1: string; p_transaction_id_2: string }
        Returns: Json
      }
      mark_connected_bank_deactivated: {
        Args: { p_stripe_financial_account_id: string; p_sync_error: string }
        Returns: {
          account_mask: string | null
          connected_at: string
          created_at: string
          data_current_through: string | null
          deactivated_at: string | null
          disconnected_at: string | null
          id: string
          institution_logo_url: string | null
          institution_name: string
          last_sync_at: string | null
          ledger_account_id: string | null
          restaurant_id: string
          status: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id: string
          sync_error: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "connected_banks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mark_connected_bank_reactivated: {
        Args: { p_stripe_financial_account_id: string }
        Returns: {
          account_mask: string | null
          connected_at: string
          created_at: string
          data_current_through: string | null
          deactivated_at: string | null
          disconnected_at: string | null
          id: string
          institution_logo_url: string | null
          institution_name: string
          last_sync_at: string | null
          ledger_account_id: string | null
          restaurant_id: string
          status: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id: string
          sync_error: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "connected_banks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mark_pos_sales_days: { Args: { p_days: Json }; Returns: undefined }
      mark_schedule_notification: {
        Args: {
          p_attempt?: number
          p_channels?: string[]
          p_error?: string
          p_id: string
          p_status: string
          p_uncertain?: boolean
        }
        Returns: boolean
      }
      mark_stale_pending_outflows: { Args: never; Returns: undefined }
      match_payroll_bank_transaction: {
        Args: { p_allocations: Json; p_bank_transaction_id: string }
        Returns: Json
      }
      matches_bank_transaction_rule: {
        Args: { p_rule_id: string; p_transaction: Json }
        Returns: boolean
      }
      matches_pos_sale_rule: {
        Args: { p_rule_id: string; p_sale: Json }
        Returns: boolean
      }
      mcp_apply_week_template: {
        Args: {
          p_expected_shifts: Json
          p_expected_template_updated_at: string
          p_merge_mode: string
          p_restaurant_id: string
          p_shifts: Json
          p_target_end: string
          p_target_start: string
          p_template_id: string
        }
        Returns: Json
      }
      mcp_availability_check_input: {
        Args: {
          p_date: string
          p_day_of_week: number
          p_end: string
          p_end_utc: string
          p_is_available: boolean
          p_kind: string
          p_start: string
          p_start_utc: string
        }
        Returns: undefined
      }
      mcp_batch_update_shifts: {
        Args: { p_changes: Json; p_restaurant_id: string }
        Returns: Json
      }
      mcp_create_draft_shift: {
        Args: {
          p_break_duration: number
          p_employee_id: string
          p_end: string
          p_id: string
          p_notes: string
          p_position: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      mcp_create_shift_templates: {
        Args: { p_restaurant_id: string; p_rows: Json }
        Returns: Json
      }
      mcp_create_time_punch: {
        Args: {
          p_employee_id: string
          p_notes: string
          p_punch_id: string
          p_punch_time: string
          p_punch_type: string
          p_reason: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      mcp_deactivate_employee: {
        Args: {
          p_employee_id: string
          p_expected_shifts: Json
          p_reason: string
          p_restaurant_id: string
          p_termination_date: string
        }
        Returns: Json
      }
      mcp_delete_shift_templates: {
        Args: { p_mode: string; p_restaurant_id: string; p_rows: Json }
        Returns: Json
      }
      mcp_delete_time_punch: {
        Args: {
          p_expected_updated_at: string
          p_punch_id: string
          p_reason: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      mcp_save_tip_split: {
        Args: {
          p_exclusions: Json
          p_expected_split_id: string
          p_expected_updated_at: string
          p_items: Json
          p_notes: string
          p_restaurant_id: string
          p_share_method: string
          p_split_date: string
          p_status: string
          p_tip_source: string
          p_total_amount: number
        }
        Returns: Json
      }
      mcp_set_availability_exception: {
        Args: {
          p_date: string
          p_employee_id: string
          p_end_local: string
          p_end_utc: string
          p_is_available: boolean
          p_note: string
          p_restaurant_id: string
          p_start_local: string
          p_start_utc: string
          p_token: string
        }
        Returns: {
          created_at: string | null
          date: string
          employee_id: string
          end_time: string | null
          id: string
          is_available: boolean
          reason: string | null
          restaurant_id: string
          start_time: string | null
          updated_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "availability_exceptions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mcp_set_recurring_availability: {
        Args: {
          p_day_of_week: number
          p_employee_id: string
          p_end_local: string
          p_is_available: boolean
          p_note: string
          p_restaurant_id: string
          p_start_local: string
          p_token: string
        }
        Returns: {
          created_at: string | null
          day_of_week: number
          employee_id: string
          end_time: string | null
          end_time_local: string | null
          id: string
          is_available: boolean
          notes: string | null
          restaurant_id: string
          start_time: string | null
          start_time_local: string | null
          updated_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "employee_availability"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      mcp_shift_template_check_batch: {
        Args: { p_restaurant_id: string; p_rows: Json }
        Returns: undefined
      }
      mcp_shift_template_check_slot: {
        Args: {
          p_area: string
          p_days: number[]
          p_end: string
          p_exclude_id: string
          p_idx: number
          p_position: string
          p_restaurant_id: string
          p_start: string
        }
        Returns: undefined
      }
      mcp_shift_template_impact: {
        Args: { p_restaurant_id: string; p_template_ids: string[] }
        Returns: {
          claims_approved: number
          claims_cancelled: number
          claims_hash: string
          claims_pending: number
          claims_rejected: number
          future_linked_shifts: number
          linked_shifts: number
          published_linked_shifts: number
          shifts_hash: string
          template_id: string
          updated_at_text: string
        }[]
      }
      mcp_shift_template_lock_rows: {
        Args: { p_restaurant_id: string; p_rows: Json }
        Returns: string[]
      }
      mcp_shift_template_parse_row: {
        Args: { p_allow_seconds?: boolean; p_idx: number; p_row: Json }
        Returns: Record<string, unknown>
      }
      mcp_shift_template_to_json: {
        Args: { t: Database["public"]["Tables"]["shift_templates"]["Row"] }
        Returns: Json
      }
      mcp_swap_shifts: {
        Args: {
          p_expected_a: string
          p_expected_b: string
          p_restaurant_id: string
          p_shift_a: string
          p_shift_b: string
        }
        Returns: Json
      }
      mcp_time_punch_check: {
        Args: { p_reason: string; p_restaurant_id: string }
        Returns: undefined
      }
      mcp_time_punch_snapshot: {
        Args: { p: Database["public"]["Tables"]["time_punches"]["Row"] }
        Returns: Json
      }
      mcp_update_employee: {
        Args: {
          p_changes: Json
          p_effective_date: string
          p_employee_id: string
          p_expected_updated_at: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      mcp_update_shift_templates: {
        Args: { p_restaurant_id: string; p_rows: Json }
        Returns: Json
      }
      mcp_update_time_punch: {
        Args: {
          p_changes: Json
          p_expected_updated_at: string
          p_punch_id: string
          p_reason: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      min_bank_txn_entry_day: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      move_statement_upload: {
        Args: {
          p_bank_id: string
          p_confirm?: boolean
          p_preview_token?: string
          p_upload_id: string
        }
        Returns: Json
      }
      no_plan: { Args: never; Returns: boolean[] }
      normalize_match_text: { Args: { p_text: string }; Returns: string }
      normalize_match_tokens: { Args: { p_text: string }; Returns: string }
      normalize_payroll: {
        Args: { p_payroll: Json; p_restaurant_id: string }
        Returns: Json
      }
      normalize_payroll_amounts: {
        Args: { p_amounts: Json; p_label: string }
        Returns: Json
      }
      num_failed: { Args: never; Returns: number }
      old_reconciled_marks: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          is_categorized: boolean
        }[]
      }
      os_name: { Args: never; Returns: string }
      pass:
        | { Args: never; Returns: string }
        | { Args: { "": string }; Returns: string }
      payroll_account: {
        Args: { p_department?: string; p_restaurant_id: string; p_role: string }
        Returns: string
      }
      payroll_accrual_days: {
        Args: { p_month: string; p_restaurant_id: string }
        Returns: Json
      }
      payroll_accrual_estimate: {
        Args: { p_month: string; p_restaurant_id: string }
        Returns: Json
      }
      payroll_accrual_split: {
        Args: { p_departments: Json; p_restaurant_id: string }
        Returns: Json
      }
      payroll_amount: { Args: { p_value: Json }; Returns: number }
      payroll_assert_access: {
        Args: { p_capability?: string; p_restaurant_id: string }
        Returns: undefined
      }
      payroll_cost_lines: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_name: string
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          is_payment: boolean
          line_kind: string
        }[]
      }
      payroll_department_name: {
        Args: { p_restaurant_id: string; p_value: Json }
        Returns: string
      }
      payroll_entry_lines: {
        Args: {
          p_deductions_account: string
          p_net_pay_account: string
          p_restaurant_id: string
          p_split: Json
          p_taxes_account: string
        }
        Returns: Json
      }
      payroll_fields: {
        Args: { p_amounts: Json }
        Returns: {
          amount: number
          field: string
        }[]
      }
      payroll_has_balance: {
        Args: { p_account_id: string; p_as_of: string }
        Returns: boolean
      }
      payroll_name_words: { Args: { p_text: string }; Returns: string[] }
      payroll_outdated_months: {
        Args: { p_restaurant_id: string }
        Returns: Json
      }
      payroll_paid_amount: {
        Args: {
          p_except_transaction?: string
          p_import_id: string
          p_kind: string
        }
        Returns: number
      }
      payroll_split: {
        Args: { p_departments: Json; p_totals: Json }
        Returns: Json
      }
      payroll_sum_amounts: { Args: { p_sets: Json }; Returns: Json }
      payroll_undo_accrual: {
        Args: { p_month: string; p_reason: string; p_restaurant_id: string }
        Returns: string[]
      }
      permanently_delete_tombstone: {
        Args: { p_restaurant_id: string; p_tombstone_id: string }
        Returns: Json
      }
      pg_version: { Args: never; Returns: string }
      pg_version_num: { Args: never; Returns: number }
      pgtap_version: { Args: never; Returns: number }
      pos_import_totals: {
        Args: { p_from: string; p_restaurant_id: string }
        Returns: Json
      }
      pos_payment_day: {
        Args: { p_row: Json; p_table: string }
        Returns: string
      }
      pos_sales_day_facts: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: {
          account_id: string
          amount: number
          kind: string
          sale_type: string
          segment_id: string
        }[]
      }
      pos_sales_day_register_total: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: number
      }
      pos_sales_day_tenders: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: {
          amount: number
          kind: string
          tender_name: string
        }[]
      }
      post_asset_depreciation: {
        Args: {
          p_asset_id: string
          p_entry_date?: string
          p_period_end: string
          p_period_start: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: string
      }
      post_bank_proposal: {
        Args: {
          p_description?: string
          p_proposal: Database["public"]["Tables"]["bank_transaction_proposals"]["Row"]
          p_skip_rebuild?: boolean
        }
        Returns: string
      }
      post_bank_transaction_entry: {
        Args: {
          p_description?: string
          p_lines: Json
          p_skip_rebuild?: boolean
          p_source?: string
          p_transaction_id: string
        }
        Returns: Json
      }
      post_card_deposits: {
        Args: { p_restaurant_id: string; p_transaction_ids: string[] }
        Returns: {
          bank_transaction_id: string
          status: string
        }[]
      }
      post_due_card_deposits: { Args: { p_limit?: number }; Returns: number }
      post_due_pos_sales_days: { Args: { p_limit?: number }; Returns: number }
      post_journal_entry: {
        Args: {
          p_description: string
          p_entry_date: string
          p_entry_kind?: string
          p_lines: Json
          p_reference_id?: string
          p_reference_key?: string
          p_reference_type: string
          p_restaurant_id: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: string
      }
      post_ledger_occurrence: {
        Args: {
          p_auto_post?: boolean
          p_description: string
          p_entry_date: string
          p_lines: Json
          p_reference_id: string
          p_reference_key: string
          p_reference_type: string
          p_restaurant_id: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: Json
      }
      post_opening_balances: {
        Args: {
          p_lines: Json
          p_opening_date: string
          p_overlap_seen?: string
          p_restaurant_id: string
          p_source?: string
        }
        Returns: Json
      }
      post_payroll_accrual: {
        Args: {
          p_departments?: Json
          p_estimate?: Json
          p_month: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      post_pos_sales_days: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          difference: number
          message: string
          pos_source: string
          sale_date: string
          status: string
        }[]
      }
      post_transfer_entry: {
        Args: {
          p_amount: number
          p_day: string
          p_description: string
          p_in_account: string
          p_out_account: string
          p_reference_id: string
          p_restaurant_id: string
          p_source?: string
        }
        Returns: string
      }
      preview_bank_feed_repair: {
        Args: { p_restaurant_id: string; p_row_limit?: number }
        Returns: Json
      }
      preview_bank_ledger_repair: {
        Args: { p_restaurant_id: string; p_row_limit?: number }
        Returns: Json
      }
      preview_ledger_segments: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: Json
      }
      preview_transfer_clearing_repair: {
        Args: { p_restaurant_id: string; p_row_limit?: number }
        Returns: Json
      }
      process_inventory_deduction: {
        Args: {
          p_pos_item_name: string
          p_quantity_sold: number
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: Json
      }
      process_unified_inventory_deduction: {
        Args: {
          p_external_order_id?: string
          p_pos_item_name: string
          p_quantity_sold: number
          p_reason_prefix?: string
          p_recipe_id?: string
          p_restaurant_id: string
          p_restaurant_timezone?: string
          p_sale_date: string
          p_sale_time?: string
          p_transaction_type?: string
        }
        Returns: Json
      }
      proposal_posting_is_active: {
        Args: {
          p_proposal: Database["public"]["Tables"]["bank_transaction_proposals"]["Row"]
          p_txn: Database["public"]["Tables"]["bank_transactions"]["Row"]
        }
        Returns: boolean
      }
      propose_rule_from_corrections: {
        Args: { p_proposal_id: string }
        Returns: undefined
      }
      publish_schedule: {
        Args: {
          p_notes?: string
          p_restaurant_id: string
          p_week_end: string
          p_week_start: string
        }
        Returns: string
      }
      punch_reminder_due: {
        Args: { p_now: string; p_punch_cutoff?: string; p_shift_id?: string }
        Returns: {
          due_at: string
          employee_email: string
          employee_id: string
          employee_name: string
          employee_user_id: string
          end_time: string
          has_old_open_punch: boolean
          kind: string
          restaurant_id: string
          restaurant_name: string
          shift_id: string
          start_time: string
          timezone: string
        }[]
      }
      punch_reminder_health: { Args: { p_now: string }; Returns: boolean }
      queue_deposit_days: {
        Args: { p_restaurant_id: string; p_statuses: string[] }
        Returns: undefined
      }
      reactivate_employee: {
        Args: {
          p_employee_id: string
          p_new_hourly_rate?: number
          p_reactivated_by: string
        }
        Returns: {
          allocate_daily: boolean | null
          area: string | null
          compensation_type: string
          contractor_payment_amount: number | null
          contractor_payment_interval: string | null
          created_at: string | null
          daily_rate_amount: number | null
          daily_rate_reference_days: number | null
          daily_rate_reference_weekly: number | null
          date_of_birth: string | null
          deactivated_at: string | null
          deactivated_by: string | null
          deactivation_reason: string | null
          email: string | null
          employment_type: string
          exempt_changed_at: string | null
          exempt_changed_by: string | null
          hire_date: string | null
          hourly_rate: number
          id: string
          is_active: boolean
          is_exempt: boolean
          last_active_date: string | null
          name: string
          notes: string | null
          pay_period_type: string | null
          phone: string | null
          position: string
          reactivated_at: string | null
          reactivated_by: string | null
          requires_time_punch: boolean | null
          restaurant_id: string
          salary_amount: number | null
          status: string
          termination_date: string | null
          tip_eligible: boolean | null
          updated_at: string | null
          user_id: string | null
        }
        SetofOptions: {
          from: "*"
          to: "employees"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      rebuild_account_balances: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      reconciliation_bank_accounts: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          connected_bank_id: string
          created_at: string
          is_card: boolean
          is_open: boolean
        }[]
      }
      reconciliation_banks: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          connected_bank_id: string
          is_card: boolean
          is_open: boolean
          problem: string
        }[]
      }
      reconciliation_changes: {
        Args: { p_restaurant_id: string; p_through?: string[] }
        Returns: {
          account_id: string
          balance_effect: number
          cleared_amount: number
          current_amount: number
          description: string
          entry_date: string
          has_new_line: boolean
          reconciliation_id: string
          source_key: string
          statement_date: string
          through: string
        }[]
      }
      reconciliation_covers: {
        Args: {
          p_is_card: boolean
          p_month_end: string
          p_statement_date: string
        }
        Returns: string
      }
      reconciliation_ledger_lines: {
        Args: { p_account_id: string; p_through: string }
        Returns: {
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          entry_id: string
          line_id: string
          reference_id: string
          reference_type: string
          reversed_by: string
          reverses: string
          source_key: string
        }[]
      }
      reconciliation_lock_bank_rows: {
        Args: { p_reconciliation_id: string }
        Returns: string[]
      }
      reconciliation_mark_bank_rows: {
        Args: { p_bank_rows: string[] }
        Returns: undefined
      }
      reconciliation_open_lines: {
        Args: { p_month_ends: string[]; p_restaurant_id: string }
        Returns: {
          account_id: string
          amount: number
          description: string
          entry_date: string
          is_new: boolean
          line_id: string
          month_end: string
          reconciliation_id: string
          source_key: string
          statement_date: string
        }[]
      }
      reconciliation_totals: {
        Args: { p_reconciliation_id: string }
        Returns: Json
      }
      reconnect_connected_bank: {
        Args: {
          p_account_mask: string
          p_institution_logo_url: string
          p_institution_name: string
          p_restaurant_id: string
          p_stripe_financial_account_id: string
        }
        Returns: {
          account_mask: string | null
          connected_at: string
          created_at: string
          data_current_through: string | null
          deactivated_at: string | null
          disconnected_at: string | null
          id: string
          institution_logo_url: string | null
          institution_name: string
          last_sync_at: string | null
          ledger_account_id: string | null
          restaurant_id: string
          status: Database["public"]["Enums"]["bank_connection_status_enum"]
          stripe_financial_account_id: string
          sync_error: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "connected_banks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_asset_purchase: {
        Args: { p_lines: Json; p_transaction_id: string }
        Returns: string
      }
      record_clear_bank_transfers: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: Json
      }
      record_integration_event: {
        Args: {
          p_actor_user_id: string
          p_details: Json
          p_event: string
          p_integration: string
          p_reason: string
          p_reason_text: string
          p_restaurant_id: string
        }
        Returns: string
      }
      record_loan_disbursement: {
        Args: {
          p_bank_transaction_id?: string
          p_date: string
          p_description?: string
          p_disbursement_id: string
          p_lines: Json
          p_loan_id: string
        }
        Returns: string
      }
      record_loan_payment: {
        Args: {
          p_escrow?: number
          p_fees?: number
          p_interest: number
          p_loan_id: string
          p_principal: number
          p_statement_balance?: number
          p_transaction_id: string
        }
        Returns: string
      }
      record_pos_sync_error: {
        Args: { p_message: string; p_pos: string; p_restaurant_id: string }
        Returns: undefined
      }
      record_proposal_entry: {
        Args: { p_entry_id: string; p_proposal_id: string }
        Returns: undefined
      }
      record_transfer_pair: {
        Args: { p_in_id: string; p_out_id: string; p_source?: string }
        Returns: string
      }
      recurring_occurrence_date: {
        Args: { p_frequency: string; p_index: number; p_start: string }
        Returns: string
      }
      refresh_card_deposit_balances: {
        Args: { p_transaction_ids: string[] }
        Returns: undefined
      }
      refresh_deposit_matches: {
        Args: {
          p_end_date: string
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: undefined
      }
      refresh_due_deposit_matches: { Args: never; Returns: number }
      refresh_imported_bank_balance: {
        Args: { p_connected_bank_id: string }
        Returns: undefined
      }
      refuse_tax_preparer: {
        Args: { p_restaurant_id: string }
        Returns: undefined
      }
      reject_open_shift_claim: {
        Args: { p_claim_id: string; p_reviewer_note?: string }
        Returns: Json
      }
      reject_shift_trade: {
        Args: {
          p_manager_note?: string
          p_manager_user_id: string
          p_trade_id: string
        }
        Returns: Json
      }
      release_feature_to_all: { Args: { p_key: string }; Returns: undefined }
      reopen_fiscal_month: {
        Args: { p_month: string; p_reason: string; p_restaurant_id: string }
        Returns: Json
      }
      repair_ledger: {
        Args: {
          p_confirm?: boolean
          p_preview_token?: string
          p_restaurant_id: string
          p_rows: Json
        }
        Returns: {
          action: string
          bank_transaction_id: string
          entry_date: string
          issues: string[]
          journal_entry_id: string
          lines: Json
          preview_token: string
          result: string
        }[]
      }
      repair_pos_import: {
        Args: {
          p_confirm?: boolean
          p_from?: string
          p_preview_token?: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      replace_journal_entry: {
        Args: {
          p_description: string
          p_entry_date: string
          p_entry_kind?: string
          p_lines: Json
          p_reason?: string
          p_reference_id?: string
          p_reference_key?: string
          p_reference_type: string
          p_restaurant_id: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: Json
      }
      replace_role_grants: {
        Args: { p_areas: Json; p_flags: string[]; p_role_id: string }
        Returns: undefined
      }
      report_old_payroll_lines: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          account_name: string
          amount: number
          bank_transaction_id: string
          description: string
          entry_date: string
          line_kind: string
          total_amount: number
          total_count: number
        }[]
      }
      reset_sales_category_accounts: {
        Args: { p_choices: Json; p_restaurant_id: string }
        Returns: undefined
      }
      resolve_asset_disposal: {
        Args: { p_asset_id: string; p_entry_id?: string }
        Returns: undefined
      }
      resolve_pending_transfer_checks: {
        Args: { p_limit?: number }
        Returns: number
      }
      resolve_segment: {
        Args: {
          p_account_id: string
          p_item_name?: string
          p_pos_category?: string
          p_pos_system?: string
          p_restaurant_id: string
          p_rule_id?: string
          p_transaction_id?: string
        }
        Returns: string
      }
      restaurant_has_commissions: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      restore_deleted_transaction: {
        Args: { p_restaurant_id: string; p_tombstone_id: string }
        Returns: Json
      }
      retag_ledger_segments: {
        Args: {
          p_confirm?: boolean
          p_end: string
          p_limit?: number
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      retag_sales_days: {
        Args: {
          p_confirm?: boolean
          p_end: string
          p_limit?: number
          p_restaurant_id: string
          p_start: string
        }
        Returns: Json
      }
      retire_gift_card_redemption_account: {
        Args: {
          p_confirm?: boolean
          p_preview_token?: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      revel_backfill_invalid_tz_restaurants: {
        Args: never
        Returns: {
          restaurant_id: string
          restaurant_name: string
          timezone: string
        }[]
      }
      revel_backfill_pending_count: { Args: never; Returns: number }
      revel_backfill_sold_at_for_restaurant: {
        Args: { p_restaurant_id: string }
        Returns: {
          dates_reaggregated: number
          orders_updated: number
          unified_sales_updated: number
        }[]
      }
      revel_created_date_to_utc: {
        Args: { p_raw: string; p_tz: string }
        Returns: string
      }
      revel_due_sync_count: { Args: never; Returns: number }
      revel_raw_created_date: { Args: { p_raw_json: Json }; Returns: string }
      revel_sync_financial_breakdown: {
        Args: { p_order_id: string; p_restaurant_id: string }
        Returns: number
      }
      revel_valid_tz: { Args: { p_tz: string }; Returns: string }
      reverse_bank_transaction_entries: {
        Args: { p_reason: string; p_source?: string; p_transaction_id: string }
        Returns: number
      }
      reverse_journal_entry: {
        Args: {
          p_entry_id: string
          p_reason: string
          p_reversal_date?: string
          p_skip_rebuild?: boolean
          p_source?: string
        }
        Returns: string
      }
      reverse_payroll_accrual: {
        Args: { p_month: string; p_reason: string; p_restaurant_id: string }
        Returns: number
      }
      reverse_payroll_import: {
        Args: {
          p_import_id: string
          p_reason: string
          p_reversal_date?: string
        }
        Returns: string
      }
      reverse_user_journal_entry: {
        Args: {
          p_closed_month_date?: string
          p_entry_id: string
          p_reason: string
          p_source?: string
        }
        Returns: Json
      }
      review_page_stats: {
        Args: { p_restaurant_id: string }
        Returns: {
          average_rating: number
          comment_count: number
          rating_count: number
          review_page_id: string
        }[]
      }
      review_response_metrics: {
        Args: { p_restaurant_id: string }
        Returns: {
          average_rating: number
          comment_count: number
          total_ratings: number
          unread_count: number
        }[]
      }
      review_response_submit_followup: {
        Args: {
          p_comment: string
          p_consent: boolean
          p_email: string
          p_name: string
          p_response_id: string
        }
        Returns: boolean
      }
      review_time_off_request: {
        Args: { p_action: string; p_override?: boolean; p_request_id: string }
        Returns: Json
      }
      role_member_counts: {
        Args: { p_restaurant_id: string }
        Returns: {
          member_count: number
          role_id: string
        }[]
      }
      rule_split_lines: {
        Args: { p_amount: number; p_split_categories: Json }
        Returns: Json
      }
      run_bank_rules: {
        Args: {
          p_approved_by: string
          p_batch_limit: number
          p_restaurant_id: string
          p_skip_rebuild: boolean
        }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      run_monthly_entries: {
        Args: {
          p_entry_date?: string
          p_items?: string[]
          p_month: string
          p_restaurant_id: string
        }
        Returns: {
          amount: number
          entry_month: string
          item_id: string
          item_name: string
          item_type: string
          journal_entry_id: string
          message: string
          status: string
        }[]
      }
      run_pos_rules: {
        Args: {
          p_batch_limit: number
          p_only_auto: boolean
          p_restaurant_id: string
        }
        Returns: {
          applied_count: number
          total_count: number
        }[]
      }
      run_recurring_journal_entries: {
        Args: { p_restaurant_id?: string; p_template_id?: string }
        Returns: number
      }
      runtests:
        | { Args: never; Returns: string[] }
        | { Args: { "": string }; Returns: string[] }
      safe_cast_timestamptz: { Args: { p_text: string }; Returns: string }
      safe_restaurant_tz: { Args: { p_tz: string }; Returns: string }
      sales_day_card_account: {
        Args: {
          p_pos_source: string
          p_restaurant_id: string
          p_sale_date: string
        }
        Returns: string
      }
      sales_day_segment_changes: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          entry_id: string
          new_lines: Json
          pos_source: string
          sale_date: string
          state: string
        }[]
      }
      sales_posting_roles: {
        Args: never
        Returns: {
          allowed_types: string[]
          default_code: number
          default_name: string
          default_subtype: string
          label: string
          name_pattern: string
          qualifier: string
          role: string
          sort_order: number
        }[]
      }
      sales_role_account: {
        Args: { p_qualifier?: string; p_restaurant_id: string; p_role: string }
        Returns: string
      }
      sales_role_allowed_types: {
        Args: { p_qualifier: string; p_role: string }
        Returns: string[]
      }
      sales_tax_ledger_rows: {
        Args: { p_end: string; p_restaurant_id: string }
        Returns: {
          entry_date: string
          entry_kind: string
          on_sales: number
          other: number
          paid: number
          returned: number
        }[]
      }
      sales_tax_register_rows: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          amount: number
          pos_system: string
          row_class: string
          sale_date: string
        }[]
      }
      save_amortization_schedule: {
        Args: { p_restaurant_id: string; p_schedule: Json }
        Returns: string
      }
      save_bank_proposals: {
        Args: { p_model?: string; p_proposals: Json; p_restaurant_id: string }
        Returns: number
      }
      save_loan: {
        Args: { p_loan: Json; p_restaurant_id: string }
        Returns: string
      }
      save_payroll_department: {
        Args: {
          p_is_private?: boolean
          p_name: string
          p_restaurant_id: string
          p_wages_account_id?: string
        }
        Returns: string
      }
      save_pos_tender_kind: {
        Args: {
          p_kind: string
          p_pos_source: string
          p_restaurant_id: string
          p_tender_name: string
        }
        Returns: undefined
      }
      save_recurring_journal_entry: {
        Args: {
          p_auto_post?: boolean
          p_end_date?: string
          p_expected_updated_at?: string
          p_frequency: string
          p_is_active?: boolean
          p_lines: Json
          p_memo: string
          p_restaurant_id: string
          p_start_date: string
          p_template_id: string
        }
        Returns: string
      }
      save_sales_posting_account: {
        Args: {
          p_account_id: string
          p_qualifier: string
          p_restaurant_id: string
          p_role: string
        }
        Returns: undefined
      }
      save_sales_posting_settings: {
        Args: {
          p_difference_limit?: number
          p_restaurant_id: string
          p_start_date: string
        }
        Returns: undefined
      }
      save_sales_posting_source: {
        Args: {
          p_is_on: boolean
          p_pos_source: string
          p_restaurant_id: string
        }
        Returns: undefined
      }
      save_schedule_plan_template: {
        Args: { p_name: string; p_restaurant_id: string; p_shifts: Json }
        Returns: Json
      }
      schedule_change_handled_before_ledger: {
        Args: { p_change_log_id: string; p_notified_at: string }
        Returns: boolean
      }
      schedule_change_recipients: {
        Args: {
          p_change_log_ids?: string[]
          p_from: string
          p_restaurant_id: string
          p_to: string
        }
        Returns: {
          change_log_id: string
          employee_id: string
          shift_date: string
        }[]
      }
      schedule_is_cancelled: { Args: { p_status: string }; Returns: boolean }
      schedule_notification_state: {
        Args: {
          p_attempts: number
          p_claimed_at: string
          p_created_at: string
          p_status: string
          p_uncertain: boolean
        }
        Returns: string
      }
      schedule_restaurant_tz: {
        Args: { p_restaurant_id: string }
        Returns: string
      }
      schedule_shift_summary: { Args: { p_data: Json }; Returns: Json }
      schedule_try_timestamptz: { Args: { p_value: string }; Returns: string }
      search_bank_lines: {
        Args: {
          p_account_id?: string
          p_amount?: number
          p_direction: string
          p_restaurant_id: string
          p_search?: string
        }
        Returns: {
          amount: number
          description: string
          line_date: string
          transaction_id: string
        }[]
      }
      search_expense_match_lines: {
        Args: {
          p_limit?: number
          p_pending_outflow_id: string
          p_search?: string
        }
        Returns: {
          amount: number
          bank_transaction_id: string
          category_id: string
          category_name: string
          description: string
          has_loan_or_asset: boolean
          institution_name: string
          line_date: string
          payee: string
          total_count: number
        }[]
      }
      search_pos_items: {
        Args: { p_limit?: number; p_restaurant_id: string; p_search?: string }
        Returns: {
          item_id: string
          item_name: string
          last_sold: string
          sales_count: number
          source: string
        }[]
      }
      search_products_by_name: {
        Args: { p_restaurant_id: string; p_search_term: string }
        Returns: {
          current_stock: number
          id: string
          name: string
          receipt_item_names: string[]
          sku: string
          uom_purchase: string
        }[]
      }
      segment_in_text: {
        Args: { p_restaurant_id: string; p_text: string }
        Returns: string
      }
      set_asset_depreciation_basis: {
        Args: {
          p_accumulated: number
          p_asset_id: string
          p_from_month: string
          p_in_service_date?: string
        }
        Returns: undefined
      }
      set_auto_transfer_setting: {
        Args: { p_enabled: boolean; p_restaurant_id: string }
        Returns: Json
      }
      set_check_bank_account_secrets: {
        Args: { p_account: string; p_id: string; p_routing: string }
        Returns: undefined
      }
      set_feature_mode: {
        Args: {
          p_evidence?: Json
          p_key: string
          p_mode: string
          p_reason: string
          p_restaurant_id: string
        }
        Returns: Json
      }
      set_feature_trial: {
        Args: { p_key: string; p_restaurant_id: string; p_role: string }
        Returns: undefined
      }
      set_monthly_entries_auto: {
        Args: { p_from_month: string; p_restaurant_id: string }
        Returns: undefined
      }
      set_preferred_product_supplier: {
        Args: {
          p_product_id: string
          p_product_supplier_id: string
          p_restaurant_id: string
        }
        Returns: undefined
      }
      set_reconciliation_lines_cleared: {
        Args: {
          p_cleared: boolean
          p_line_ids: string[]
          p_reconciliation_id: string
        }
        Returns: Json
      }
      set_tax_line: {
        Args: {
          p_account_id: string
          p_note?: string
          p_restaurant_id: string
          p_tax_form?: string
          p_tax_line?: string
        }
        Returns: undefined
      }
      set_tax_package_lock: {
        Args: { p_locked: boolean; p_package_id: string }
        Returns: undefined
      }
      set_transaction_segment: {
        Args: {
          p_account_id?: string
          p_clear?: boolean
          p_segment_id?: string
          p_transaction_id: string
        }
        Returns: Json
      }
      setup_payroll_accounts: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      shares_restaurant_beyond_tax_role: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      shift_template_assigned_count: {
        Args: {
          p_date: string
          p_restaurant_id: string
          p_template_id: string
          p_tz: string
        }
        Returns: number
      }
      shift_trade_pickup_findings: {
        Args: {
          p_employee_id: string
          p_include_deadline?: boolean
          p_trade_id: string
        }
        Returns: Json
      }
      shift_trade_pickup_findings_eval: {
        Args: {
          p_employee: Database["public"]["Tables"]["employees"]["Row"]
          p_include_deadline: boolean
          p_settings: Database["public"]["Tables"]["staffing_settings"]["Row"]
          p_shift: Database["public"]["Tables"]["shifts"]["Row"]
          p_threshold_hours: number
          p_trade: Database["public"]["Tables"]["shift_trades"]["Row"]
          p_tz: string
        }
        Returns: Json
      }
      shift_trade_pickup_restaurant_values: {
        Args: { p_restaurant_id: string }
        Returns: Record<string, unknown>
      }
      show_limit: { Args: never; Returns: number }
      show_trgm: { Args: { "": string }; Returns: string[] }
      skip:
        | { Args: { how_many: number; why: string }; Returns: string }
        | { Args: { "": string }; Returns: string }
      single_bank_transfer_pairs: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          entry_day: string
          inflow_description: string
          inflow_id: string
          outflow_description: string
          outflow_id: string
        }[]
      }
      skip_ledger_occurrence: {
        Args: { p_occurrence_id: string; p_reason: string; p_version: number }
        Returns: Json
      }
      soundex: { Args: { "": string }; Returns: string }
      split_asset: {
        Args: {
          p_asset_id: string
          p_restaurant_id: string
          p_split_quantity: number
        }
        Returns: string
      }
      split_bank_transaction: {
        Args: { p_splits: Json; p_transaction_id: string }
        Returns: Json
      }
      split_pos_sale: {
        Args: { p_sale_id: string; p_splits: Json }
        Returns: {
          message: string
          success: boolean
        }[]
      }
      square_business_day: {
        Args: {
          p_created_at: string
          p_order_id: string
          p_restaurant_id: string
        }
        Returns: string
      }
      square_day_refunds: {
        Args: { p_restaurant_id: string; p_sale_date: string }
        Returns: {
          amount: number
          payment_id: string
        }[]
      }
      start_bank_reconciliation: {
        Args: {
          p_account_id?: string
          p_connected_bank_id: string
          p_end_balance: number
          p_fee?: number
          p_interest?: number
          p_statement_date: string
        }
        Returns: string
      }
      start_sales_posting: {
        Args: {
          p_difference_limit?: number
          p_restaurant_id: string
          p_sources?: Json
          p_start_date: string
        }
        Returns: undefined
      }
      statement_move_problem: {
        Args: { p_transaction_id: string }
        Returns: string
      }
      stop_amortization_schedule: {
        Args: { p_last_month: string; p_schedule_id: string }
        Returns: undefined
      }
      stop_feature_for_all: { Args: { p_key: string }; Returns: undefined }
      stop_transfer_clearing: {
        Args: { p_confirm?: boolean; p_restaurant_id: string }
        Returns: Json
      }
      suggest_bank_transfers: {
        Args: { p_limit?: number; p_restaurant_id: string }
        Returns: {
          amount: number
          days_apart: number
          inflow_bank: string
          inflow_date: string
          inflow_description: string
          inflow_id: string
          other_choices: number
          outflow_bank: string
          outflow_date: string
          outflow_description: string
          outflow_id: string
        }[]
      }
      suggest_loan_payment_split: {
        Args: { p_loan_id: string; p_transaction_id: string }
        Returns: {
          balance_before: number
          interest: number
          interest_from: string
          interest_months: number
          payment_amount: number
          payment_date: string
          principal: number
          unassigned: number
        }[]
      }
      suggest_payroll_withdrawals: {
        Args: { p_import_id: string; p_show_all?: boolean }
        Returns: {
          amount: number
          bank_transaction_id: string
          description: string
          entry_day: string
          is_deposit: boolean
          kinds: string[]
        }[]
      }
      suggest_pending_outflow_matches: {
        Args: { p_pending_outflow_id?: string; p_restaurant_id: string }
        Returns: {
          amount_delta: number
          bank_transaction_id: string
          category_id: string
          category_name: string
          date_delta: number
          line_amount: number
          line_date: string
          line_description: string
          match_score: number
          payee_similarity: string
          pending_outflow_id: string
        }[]
      }
      suggest_report_section: {
        Args: { p_name: string; p_subtype: string; p_type: string }
        Returns: string
      }
      suggest_sales_posting_accounts: {
        Args: { p_restaurant_id: string }
        Returns: {
          account_id: string
          allowed_types: string[]
          can_add: boolean
          example_items: string[]
          is_ready: boolean
          is_required: boolean
          label: string
          qualifier: string
          role: string
          sort_order: number
          suggested_account_id: string
        }[]
      }
      suggest_supplier_for_payee: {
        Args: { p_payee_name: string; p_restaurant_id: string }
        Returns: {
          match_confidence: number
          match_type: string
          supplier_id: string
          supplier_name: string
        }[]
      }
      sync_all_focus_to_unified_sales: {
        Args: never
        Returns: {
          restaurant_id: string
          rows_synced: number
        }[]
      }
      sync_all_focus_transactions_to_unified_sales: {
        Args: never
        Returns: {
          restaurant_id: string
          rows_synced: number
        }[]
      }
      sync_all_shift4_to_unified_sales: {
        Args: never
        Returns: {
          restaurant_id: string
          rows_synced: number
        }[]
      }
      sync_all_toast_to_unified_sales: {
        Args: never
        Returns: {
          orders_synced: number
          restaurant_id: string
        }[]
      }
      sync_clover_to_unified_sales: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      sync_focus_to_unified_sales:
        | {
            Args: {
              p_end_date: string
              p_restaurant_id: string
              p_start_date: string
            }
            Returns: number
          }
        | { Args: { p_restaurant_id: string }; Returns: number }
      sync_focus_transactions_to_unified_sales:
        | {
            Args: {
              p_end_date: string
              p_restaurant_id: string
              p_start_date: string
            }
            Returns: number
          }
        | { Args: { p_restaurant_id: string }; Returns: number }
      sync_revel_to_unified_sales: {
        Args: {
          p_end_date?: string
          p_restaurant_id: string
          p_start_date?: string
        }
        Returns: number
      }
      sync_shift4_to_unified_sales: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      sync_sling_to_shifts_and_punches: {
        Args: {
          p_end_date?: string
          p_restaurant_id: string
          p_start_date?: string
        }
        Returns: undefined
      }
      sync_square_to_unified_sales: {
        Args: { p_restaurant_id: string }
        Returns: number
      }
      sync_toast_to_unified_sales:
        | {
            Args: {
              p_end_date: string
              p_restaurant_id: string
              p_start_date: string
            }
            Returns: number
          }
        | { Args: { p_restaurant_id: string }; Returns: number }
      tax_package_build: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          is_available: boolean
          page: number
          reason: string
          rows: Json
          section: string
          section_order: number
        }[]
      }
      tax_package_equipment: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          accumulated_depreciation: number
          asset_id: string
          asset_name: string
          category: string
          depreciation_in_period: number
          disposal_date: string
          line_order: number
          line_type: string
          net_book_value: number
          purchase_cost: number
          purchase_date: string
          salvage_value: number
          serial_number: string
          useful_life_months: number
        }[]
      }
      tax_package_loans: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          is_available: boolean
          reason: string
          rows: Json
        }[]
      }
      tax_package_mark: {
        Args: { p_end: string; p_restaurant_id: string }
        Returns: number
      }
      tax_package_months: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: Json
      }
      tax_package_reconciliations: {
        Args: { p_end: string; p_restaurant_id: string; p_start: string }
        Returns: {
          is_available: boolean
          reason: string
          rows: Json
        }[]
      }
      tax_preparer_restaurant_ids: { Args: never; Returns: string[] }
      text_soundex: { Args: { "": string }; Returns: string }
      throws_ok: { Args: { "": string }; Returns: string }
      time_within_window: {
        Args: {
          p_shift_end: string
          p_shift_start: string
          p_window_end: string
          p_window_start: string
        }
        Returns: boolean
      }
      toast_order_service_charge: { Args: { p_order: Json }; Returns: number }
      toast_payment_is_settled:
        | { Args: { p_status: string }; Returns: boolean }
        | { Args: { p_status: string; p_type: string }; Returns: boolean }
      toast_refund_date: {
        Args: { p_payment: Json; p_payment_date: string }
        Returns: string
      }
      toast_two_day_payments: {
        Args: { p_restaurant_id: string; p_sale_date: string }
        Returns: {
          amount: number
          kind: string
        }[]
      }
      toast_sync_financial_breakdown: {
        Args: { p_order_guid: string; p_restaurant_id: string }
        Returns: number
      }
      todo:
        | { Args: { how_many: number; why: string }; Returns: boolean[] }
        | { Args: { how_many: number; why: string }; Returns: boolean[] }
        | { Args: { how_many: number }; Returns: boolean[] }
        | { Args: { why: string }; Returns: boolean[] }
      todo_end: { Args: never; Returns: boolean[] }
      todo_start:
        | { Args: { "": string }; Returns: boolean[] }
        | { Args: never; Returns: boolean[] }
      transfer_clearing_repair_rows: {
        Args: { p_restaurant_id: string }
        Returns: {
          amount: number
          bank_name: string
          bank_transaction_id: string
          description: string
          entry_date: string
          journal_entry_id: string
          partner_id: string
          status: string
        }[]
      }
      trigger_square_periodic_sync: { Args: never; Returns: undefined }
      unaccent: { Args: { "": string }; Returns: string }
      uncategorize_bank_transaction: {
        Args: { p_transaction_id: string }
        Returns: Json
      }
      undo_bank_automation: { Args: { p_proposal_id: string }; Returns: Json }
      undo_bank_reconciliation: {
        Args: { p_reason: string; p_reconciliation_id: string }
        Returns: Json
      }
      undo_bank_transfer: {
        Args: {
          p_reason: string
          p_reversal_date?: string
          p_transaction_id: string
        }
        Returns: Json
      }
      undo_exclude_bank_transaction: {
        Args: { p_transaction_id: string }
        Returns: Json
      }
      undo_monthly_entry: {
        Args: {
          p_item_id: string
          p_item_type: string
          p_month: string
          p_reason: string
          p_reversal_date?: string
        }
        Returns: undefined
      }
      undo_template_hours_cascade: {
        Args: { p_batch_id: string; p_restaurant_id: string }
        Returns: Json
      }
      unlink_pending_outflow: {
        Args: { p_pending_outflow_id: string }
        Returns: Json
      }
      unmatch_payroll_bank_transaction: {
        Args: { p_bank_transaction_id: string; p_reason: string }
        Returns: undefined
      }
      unpublish_schedule: {
        Args: {
          p_reason?: string
          p_restaurant_id: string
          p_week_end: string
          p_week_start: string
        }
        Returns: number
      }
      update_check_bank_account_routing: {
        Args: { p_id: string; p_routing: string }
        Returns: undefined
      }
      update_prep_recipe_ingredients: {
        Args: { p_ingredients?: Json; p_prep_recipe_id: string }
        Returns: undefined
      }
      update_schedule_plan_template: {
        Args: {
          p_expected_updated_at: string
          p_name: string
          p_restaurant_id: string
          p_shifts: Json
          p_template_id: string
        }
        Returns: Json
      }
      update_shift_series: {
        Args: {
          p_end_time_delta?: unknown
          p_from_time?: string
          p_include_locked?: boolean
          p_parent_id: string
          p_restaurant_id: string
          p_scope: string
          p_start_time_delta?: unknown
          p_updates: Json
        }
        Returns: {
          locked_count: number
          updated_count: number
        }[]
      }
      update_shift_template_with_cascade: {
        Args: {
          p_area: string
          p_break_duration: number
          p_capacity: number
          p_cascade: boolean
          p_days: number[]
          p_drifted_shift_ids: string[]
          p_end_time: string
          p_name: string
          p_position: string
          p_restaurant_id: string
          p_start_time: string
          p_template_id: string
        }
        Returns: Json
      }
      upsert_product_supplier: {
        Args: {
          p_product_id: string
          p_quantity: number
          p_restaurant_id: string
          p_supplier_id: string
          p_unit_cost: number
        }
        Returns: undefined
      }
      upsert_stripe_bank_balance: {
        Args: {
          p_account_mask: string
          p_account_name: string
          p_account_type: string
          p_as_of_date?: string
          p_available_balance: number
          p_connected_bank_id: string
          p_currency: string
          p_current_balance: number
          p_is_active: boolean
          p_stripe_financial_account_id: string
        }
        Returns: {
          account_mask: string | null
          account_name: string
          account_type: string | null
          as_of_date: string
          available_balance: number | null
          connected_bank_id: string
          created_at: string
          currency: string
          current_balance: number
          id: string
          is_active: boolean
          stripe_financial_account_id: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "bank_account_balances"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      user_has_capability: {
        Args: { p_capability: string; p_restaurant_id: string }
        Returns: boolean
      }
      user_has_restaurant_access: {
        Args: { p_require_manager_role?: boolean; p_restaurant_id: string }
        Returns: boolean
      }
      user_has_role: {
        Args: { p_restaurant_id: string; p_roles: string[] }
        Returns: boolean
      }
      user_is_collaborator: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      user_is_internal_team: {
        Args: { p_restaurant_id: string }
        Returns: boolean
      }
      users_in_trial_email_window: {
        Args: never
        Returns: {
          activated: boolean
          email: string
          email_type: string
          full_name: string
          restaurant_id: string
          trial_day: number
          user_id: string
        }[]
      }
      validate_schedule_plan_template_shifts: {
        Args: { p_restaurant_id: string; p_shifts: Json }
        Returns: undefined
      }
      vendor_text_match: {
        Args: { p_a: string; p_b: string }
        Returns: boolean
      }
      verify_employee_can_login: {
        Args: { p_user_id?: string }
        Returns: {
          can_login: boolean
          employee_id: string
          employee_name: string
          is_active: boolean
          reason: string
        }[]
      }
      verify_employee_pin: {
        Args: { p_pin: string; p_restaurant_id: string }
        Returns: {
          employee_id: string
          employee_name: string
          is_valid: boolean
          reason: string
        }[]
      }
      void_loan_disbursement: {
        Args: {
          p_disbursement_id: string
          p_reason: string
          p_reversal_date?: string
        }
        Returns: undefined
      }
      void_loan_payment: {
        Args: { p_payment_id: string; p_reason: string }
        Returns: undefined
      }
    }
    Enums: {
      account_subtype_enum:
        | "cash"
        | "bank"
        | "accounts_receivable"
        | "inventory"
        | "fixed_assets"
        | "other_current_assets"
        | "other_assets"
        | "accounts_payable"
        | "credit_card"
        | "loan"
        | "other_current_liabilities"
        | "long_term_liabilities"
        | "owners_equity"
        | "retained_earnings"
        | "sales"
        | "other_income"
        | "cost_of_goods_sold"
        | "operating_expenses"
        | "payroll"
        | "tax_expense"
        | "other_expenses"
        | "prepaid_expenses"
        | "accumulated_depreciation"
        | "payroll_liabilities"
        | "deferred_revenue"
        | "other_liabilities"
        | "distributions"
        | "food_sales"
        | "beverage_sales"
        | "alcohol_sales"
        | "catering_income"
        | "food_cost"
        | "beverage_cost"
        | "packaging_cost"
        | "labor"
        | "rent"
        | "utilities"
        | "marketing"
        | "insurance"
        | "repairs_maintenance"
        | "professional_fees"
        | "depreciation"
      account_type_enum:
        | "asset"
        | "liability"
        | "equity"
        | "revenue"
        | "expense"
        | "cogs"
      asset_status_enum: "active" | "disposed" | "fully_depreciated"
      bank_connection_status_enum:
        | "connected"
        | "disconnected"
        | "requires_reauth"
        | "error"
      measurement_unit:
        | "oz"
        | "ml"
        | "cup"
        | "tbsp"
        | "tsp"
        | "lb"
        | "kg"
        | "g"
        | "bottle"
        | "can"
        | "bag"
        | "box"
        | "piece"
        | "serving"
        | "L"
        | "gal"
        | "qt"
        | "pint"
        | "jar"
        | "container"
        | "case"
        | "package"
        | "dozen"
        | "each"
        | "unit"
        | "inch"
        | "cm"
        | "mm"
        | "ft"
        | "meter"
        | "fl oz"
      production_run_status:
        | "planned"
        | "in_progress"
        | "completed"
        | "cancelled"
        | "draft"
      transaction_review_status:
        | "for_review"
        | "categorized"
        | "excluded"
        | "reconciled"
      transaction_status_enum: "pending" | "posted" | "reconciled" | "void"
    }
    CompositeTypes: {
      _time_trial_type: {
        a_time: number | null
      }
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      account_subtype_enum: [
        "cash",
        "bank",
        "accounts_receivable",
        "inventory",
        "fixed_assets",
        "other_current_assets",
        "other_assets",
        "accounts_payable",
        "credit_card",
        "loan",
        "other_current_liabilities",
        "long_term_liabilities",
        "owners_equity",
        "retained_earnings",
        "sales",
        "other_income",
        "cost_of_goods_sold",
        "operating_expenses",
        "payroll",
        "tax_expense",
        "other_expenses",
        "prepaid_expenses",
        "accumulated_depreciation",
        "payroll_liabilities",
        "deferred_revenue",
        "other_liabilities",
        "distributions",
        "food_sales",
        "beverage_sales",
        "alcohol_sales",
        "catering_income",
        "food_cost",
        "beverage_cost",
        "packaging_cost",
        "labor",
        "rent",
        "utilities",
        "marketing",
        "insurance",
        "repairs_maintenance",
        "professional_fees",
        "depreciation",
      ],
      account_type_enum: [
        "asset",
        "liability",
        "equity",
        "revenue",
        "expense",
        "cogs",
      ],
      asset_status_enum: ["active", "disposed", "fully_depreciated"],
      bank_connection_status_enum: [
        "connected",
        "disconnected",
        "requires_reauth",
        "error",
      ],
      measurement_unit: [
        "oz",
        "ml",
        "cup",
        "tbsp",
        "tsp",
        "lb",
        "kg",
        "g",
        "bottle",
        "can",
        "bag",
        "box",
        "piece",
        "serving",
        "L",
        "gal",
        "qt",
        "pint",
        "jar",
        "container",
        "case",
        "package",
        "dozen",
        "each",
        "unit",
        "inch",
        "cm",
        "mm",
        "ft",
        "meter",
        "fl oz",
      ],
      production_run_status: [
        "planned",
        "in_progress",
        "completed",
        "cancelled",
        "draft",
      ],
      transaction_review_status: [
        "for_review",
        "categorized",
        "excluded",
        "reconciled",
      ],
      transaction_status_enum: ["pending", "posted", "reconciled", "void"],
    },
  },
} as const


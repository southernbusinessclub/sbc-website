// Hand-written to match supabase/migrations/*.sql. Once a live project exists,
// regenerate with `supabase gen types typescript --linked` and replace this file.

export interface Database {
  public: {
    Tables: {
      members: {
        Row: {
          id: string;
          user_id: string | null;
          first_name: string;
          last_name: string;
          email: string;
          phone: string | null;
          standing: string | null;
          major: string | null;
          member_since: string;
          officer_role: string | null;
          position_key: string | null;
          sms_opt_in: boolean;
          directory_opt_in: boolean;
          interests: string[];
          notes: string | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["members"]["Row"]> & {
          first_name: string;
          last_name: string;
          email: string;
          member_since: string;
        };
        Update: Partial<Database["public"]["Tables"]["members"]["Row"]>;
        Relationships: [];
      };
      dues: {
        Row: {
          id: string;
          member_id: string;
          school_year: string;
          paid: boolean;
          recorded_by: string | null;
          recorded_at: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["dues"]["Row"]> & {
          member_id: string;
          school_year: string;
        };
        Update: Partial<Database["public"]["Tables"]["dues"]["Row"]>;
        Relationships: [];
      };
      join_requests: {
        Row: {
          id: string;
          user_id: string | null;
          first_name: string;
          last_name: string;
          email: string;
          phone: string | null;
          standing: string | null;
          major: string | null;
          interests: string[];
          sms_opt_in: boolean;
          directory_opt_in: boolean;
          notes: string | null;
          status: "pending" | "approved" | "declined";
          created_at: string;
          resolved_at: string | null;
          resolved_by: string | null;
        };
        Insert: Partial<Database["public"]["Tables"]["join_requests"]["Row"]> & {
          first_name: string;
          last_name: string;
          email: string;
        };
        Update: Partial<Database["public"]["Tables"]["join_requests"]["Row"]>;
        Relationships: [];
      };
      events: {
        Row: {
          id: string;
          title: string;
          event_date: string | null;
          event_time: string | null;
          location: string | null;
          description: string | null;
          category: string | null;
          topic: string | null;
          is_signature: boolean;
          published: boolean;
          member_value_usd: number | null;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["events"]["Row"]> & { title: string };
        Update: Partial<Database["public"]["Tables"]["events"]["Row"]>;
        Relationships: [];
      };
      rsvps: {
        Row: {
          id: string;
          event_id: string;
          member_id: string;
          created_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["rsvps"]["Row"]> & {
          event_id: string;
          member_id: string;
        };
        Update: Partial<Database["public"]["Tables"]["rsvps"]["Row"]>;
        Relationships: [];
      };
      event_feedback: {
        Row: {
          id: string;
          event_id: string;
          member_id: string;
          rating: number | null;
          comment: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Partial<Database["public"]["Tables"]["event_feedback"]["Row"]> & {
          event_id: string;
          member_id: string;
        };
        Update: Partial<Database["public"]["Tables"]["event_feedback"]["Row"]>;
        Relationships: [];
      };
      officer_positions: {
        Row: { key: string; title: string; reports_to: string | null; leads: boolean; sort: number };
        Insert: Database["public"]["Tables"]["officer_positions"]["Row"];
        Update: Partial<Database["public"]["Tables"]["officer_positions"]["Row"]>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      is_officer: { Args: Record<string, never>; Returns: boolean };
      current_member_id: { Args: Record<string, never>; Returns: string | null };
      check_roster: {
        Args: { lookup_email: string; lookup_school_year: string };
        Returns: Array<{
          member_id: string;
          first_name: string;
          last_name: string;
          major: string | null;
          standing: string | null;
          member_since: string;
          dues_paid: boolean;
        }>;
      };
      claim_roster: {
        Args: { lookup_email: string };
        Returns: Database["public"]["Tables"]["members"]["Row"];
      };
      update_my_profile: {
        Args: {
          new_phone: string | null;
          new_sms_opt_in: boolean;
          new_directory_opt_in: boolean;
          new_notes: string | null;
        };
        Returns: Database["public"]["Tables"]["members"]["Row"];
      };
      approve_join_request: {
        Args: { request_id: string };
        Returns: Database["public"]["Tables"]["members"]["Row"];
      };
      decline_join_request: {
        Args: { request_id: string };
        Returns: undefined;
      };
      is_leader: { Args: Record<string, never>; Returns: boolean };
      save_officer_role: {
        Args: { p_key: string | null; p_title: string; p_reports_to: string | null; p_leads: boolean };
        Returns: string;
      };
      delete_officer_role: { Args: { p_key: string }; Returns: undefined };
      feedback_current_round: {
        Args: Record<string, never>;
        Returns: Array<{ round_name: string; closes_at: string }>;
      };
      my_feedback_assignments: {
        Args: Record<string, never>;
        Returns: Array<{
          assignment_id: string;
          round_name: string;
          closes_at: string;
          leader_name: string;
          leader_label: string;
          questions: string[];
          submitted: boolean;
        }>;
      };
      submit_leader_feedback: {
        Args: {
          p_assignment_id: string;
          p_ratings: number[];
          p_keep_doing: string;
          p_start_doing: string;
          p_change_or_stop: string;
        };
        Returns: undefined;
      };
      my_feedback_results: {
        Args: Record<string, never>;
        Returns: Array<{
          round_name: string;
          closed_at: string;
          leader_label: string;
          response_count: number;
          questions: string[];
          averages: Array<number | null>;
          keep_doing: string[];
          start_doing: string[];
          change_or_stop: string[];
        }>;
      };
      feedback_round_progress: {
        Args: Record<string, never>;
        Returns: Array<{ round_name: string; kind: string; closes_at: string; submitted: number; assigned: number }>;
      };
      open_extra_feedback_round: { Args: Record<string, never>; Returns: string };
      feedback_form_previews: {
        Args: Record<string, never>;
        Returns: Array<{
          leader_name: string;
          leader_label: string;
          position_name: string;
          questions: string[];
          source: "open" | "next";
        }>;
      };
      feedback_config: { Args: Record<string, never>; Returns: FeedbackConfig | null };
      save_feedback_config: {
        Args: {
          p_questions: Array<{ id?: string; leader_position: string | null; text: string }>;
          p_pairs: Array<{ reviewer_position: string; leader_position: string }>;
        };
        Returns: { changed: boolean; applied_to_open_round: boolean };
      };
      feedback_schedule: {
        Args: Record<string, never>;
        Returns: Array<{
          school_year_start: number;
          term: "fall" | "christmas" | "spring";
          opens_on: string | null;
          break_starts_on: string | null;
          closes_on: string | null;
          state: "empty" | "past" | "current" | "upcoming";
          round_status: "scheduled" | "open" | "closed" | null;
          confirmed: boolean;
        }>;
      };
      save_feedback_schedule: {
        Args: {
          p_school_year_start: number;
          p_windows: Array<{ term: string; opens_on: string; break_starts_on: string; closes_on: string }>;
        };
        Returns: undefined;
      };
      confirm_feedback_schedule: { Args: { p_school_year_start: number }; Returns: undefined };
      feedback_emails_due: {
        Args: Record<string, never>;
        Returns: Array<{
          batch_key: string;
          kind: "opened" | "reminder" | "schedule";
          email: string;
          first_name: string;
          round_name: string | null;
          closes_at: string | null;
          school_year_start: number | null;
        }>;
      };
      feedback_mark_email_sent: { Args: { p_batch_key: string }; Returns: undefined };
    };
  };
}

export interface FeedbackConfig {
  positions: Array<{ key: string; title: string; name: string; leads: boolean; holders: Array<{ id: string; name: string }> }>;
  questions: Array<{ id: string; leader_position: string | null; text: string }>;
  pairs: Array<{ reviewer_position: string; leader_position: string }>;
  open_round: { name: string; has_responses: boolean } | null;
  log: Array<{ changed_at: string; by: string; what: string }>;
}

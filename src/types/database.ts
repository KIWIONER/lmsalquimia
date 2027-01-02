export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export interface Database {
  lmsalquimia: {
    Tables: {
      profiles: {
        Row: {
          id: string
          email: string | null
          display_name: string | null
          role: 'student' | 'teacher' | 'admin'
          tenant_id: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          email?: string | null
          display_name?: string | null
          role?: 'student' | 'teacher' | 'admin'
          tenant_id?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          email?: string | null
          display_name?: string | null
          role?: 'student' | 'teacher' | 'admin'
          tenant_id?: string
          created_at?: string
          updated_at?: string
        }
      }
      asignaturas: {
        Row: {
          id: string
          tenant_id: string
          slug: string
          nombre: string
          owner_id: string
          created_at: string
        }
        Insert: {
          id?: string
          tenant_id?: string
          slug: string
          nombre: string
          owner_id: string
          created_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          slug?: string
          nombre?: string
          owner_id?: string
          created_at?: string
        }
      }
      subject_members: {
        Row: {
          id: string
          tenant_id: string
          subject_id: string
          user_id: string
          subject_role: 'editor' | 'collaborator'
          can_edit_drafts: boolean
          can_manage_tasks: boolean
          can_view_progress: boolean
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          tenant_id: string
          subject_id: string
          user_id: string
          subject_role: 'editor' | 'collaborator'
          can_edit_drafts?: boolean
          can_manage_tasks?: boolean
          can_view_progress?: boolean
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          subject_id?: string
          user_id?: string
          subject_role?: 'editor' | 'collaborator'
          can_edit_drafts?: boolean
          can_manage_tasks?: boolean
          can_view_progress?: boolean
          created_by?: string | null
          created_at?: string
          updated_at?: string
        }
      }
      documentos: {
        Row: {
          id: string
          tenant_id: string
          owner_id: string | null
          asignatura_id: string | null
          nombre: string
          carpeta: string
          url: string | null
          orden: number | null
          estado: 'borrador' | 'publicado'
          verification_report: Json | null
          created_at: string
        }
        Insert: {
          id?: string
          tenant_id?: string
          owner_id?: string | null
          asignatura_id?: string | null
          nombre: string
          carpeta: string
          url?: string | null
          orden?: number | null
          estado?: 'borrador' | 'publicado'
          verification_report?: Json | null
          created_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          owner_id?: string | null
          asignatura_id?: string | null
          nombre?: string
          carpeta?: string
          url?: string | null
          orden?: number | null
          estado?: 'borrador' | 'publicado'
          verification_report?: Json | null
          created_at?: string
        }
      }
      tarjetas: {
        Row: {
          id: string
          tenant_id: string
          owner_id: string | null
          documento_id: string
          titulo: string
          contenido: string
          orden: number
          needs_review: boolean
          created_at: string
        }
        Insert: {
          id?: string
          tenant_id?: string
          owner_id?: string | null
          documento_id: string
          titulo: string
          contenido: string
          orden: number
          needs_review?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          owner_id?: string | null
          documento_id?: string
          titulo?: string
          contenido?: string
          orden?: number
          needs_review?: boolean
          created_at?: string
        }
      }
      tasks: {
        Row: {
          id: string
          tenant_id: string
          created_by: string | null
          assigned_to: string | null
          subject_slug: string | null
          origin: 'student' | 'teacher'
          title: string
          description: string | null
          due_at: string | null
          grading_mode: 'numeric_10' | 'pass_fail' | null
          status: 'pending' | 'in_progress' | 'submitted' | 'graded' | 'needs_revision'
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          tenant_id: string
          created_by?: string | null
          assigned_to?: string | null
          subject_slug?: string | null
          origin: 'student' | 'teacher'
          title: string
          description?: string | null
          due_at?: string | null
          grading_mode?: 'numeric_10' | 'pass_fail' | null
          status?: 'pending' | 'in_progress' | 'submitted' | 'graded' | 'needs_revision'
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          created_by?: string | null
          assigned_to?: string | null
          subject_slug?: string | null
          origin?: 'student' | 'teacher'
          title?: string
          description?: string | null
          due_at?: string | null
          grading_mode?: 'numeric_10' | 'pass_fail' | null
          status?: 'pending' | 'in_progress' | 'submitted' | 'graded' | 'needs_revision'
          created_at?: string
          updated_at?: string
        }
      }
      task_submissions: {
        Row: {
          id: string
          task_id: string
          student_id: string
          tenant_id: string
          submission_text: string | null
          submission_url: string | null
          submitted_at: string
          grade_numeric: number | null
          grade_pass_fail: 'passed' | 'failed' | null
          teacher_feedback: string | null
          graded_by: string | null
          graded_at: string | null
        }
        Insert: {
          id?: string
          task_id: string
          student_id: string
          tenant_id: string
          submission_text?: string | null
          submission_url?: string | null
          submitted_at?: string
          grade_numeric?: number | null
          grade_pass_fail?: 'passed' | 'failed' | null
          teacher_feedback?: string | null
          graded_by?: string | null
          graded_at?: string | null
        }
        Update: {
          id?: string
          task_id?: string
          student_id?: string
          tenant_id?: string
          submission_text?: string | null
          submission_url?: string | null
          submitted_at?: string
          grade_numeric?: number | null
          grade_pass_fail?: 'passed' | 'failed' | null
          teacher_feedback?: string | null
          graded_by?: string | null
          graded_at?: string | null
        }
      }
      calendar_events: {
        Row: {
          id: string
          tenant_id: string
          created_by: string | null
          title: string
          description: string | null
          event_type: 'exam' | 'deadline' | 'class' | 'study'
          starts_at: string
          ends_at: string | null
          task_id: string | null
          ics_uid: string
          ics_sequence: number
          is_cancelled: boolean
          updated_at: string
        }
        Insert: {
          id?: string
          tenant_id: string
          created_by?: string | null
          title: string
          description?: string | null
          event_type?: 'exam' | 'deadline' | 'class' | 'study'
          starts_at: string
          ends_at?: string | null
          task_id?: string | null
          ics_uid: string
          ics_sequence?: number
          is_cancelled?: boolean
          updated_at?: string
        }
        Update: {
          id?: string
          tenant_id?: string
          created_by?: string | null
          title?: string
          description?: string | null
          event_type?: 'exam' | 'deadline' | 'class' | 'study'
          starts_at?: string
          ends_at?: string | null
          task_id?: string | null
          ics_uid?: string
          ics_sequence?: number
          is_cancelled?: boolean
          updated_at?: string
        }
      }
      user_notification_preferences: {
        Row: {
          user_id: string
          tenant_id: string
          notification_email: string | null
          notification_email_verified_at: string | null
          verification_token_hash: string | null
          verification_expires_at: string | null
          updated_at: string
        }
        Insert: {
          user_id: string
          tenant_id: string
          notification_email?: string | null
          notification_email_verified_at?: string | null
          verification_token_hash?: string | null
          verification_expires_at?: string | null
          updated_at?: string
        }
        Update: {
          user_id?: string
          tenant_id?: string
          notification_email?: string | null
          notification_email_verified_at?: string | null
          verification_token_hash?: string | null
          verification_expires_at?: string | null
          updated_at?: string
        }
      }
    }
  }
}

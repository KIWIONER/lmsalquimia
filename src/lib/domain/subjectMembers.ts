import { z } from 'zod';

export type SubjectRole = 'editor' | 'collaborator';

export interface CollaboratorPermissions {
  can_edit_drafts: boolean;
  can_manage_tasks: boolean;
  can_view_progress: boolean;
}

export interface SubjectMemberDTO extends CollaboratorPermissions {
  id: string;
  tenant_id: string;
  subject_id: string;
  user_id: string;
  email: string;
  display_name: string;
  subject_role: SubjectRole;
  created_at?: string;
}

export interface ProfileSubjectItem {
  id: string;
  slug: string;
  nombre: string;
  owner_id: string;
  editor_name?: string;
  subject_role: SubjectRole;
  can_edit_drafts: boolean;
  can_manage_tasks: boolean;
  can_view_progress: boolean;
}

/**
 * `PATCH /api/profile`: estricto (rechaza cualquier intento de modificar `role` o `tenant_id`).
 */
export const UpdateProfileSchema = z
  .object({
    display_name: z.string().trim().min(1, 'El nombre no puede estar vacío.').max(120),
  })
  .strict();

export const AddCollaboratorSchema = z.object({
  email: z.string().trim().email('Introduce un email válido.').max(254),
  can_edit_drafts: z.boolean().optional().default(false),
  can_manage_tasks: z.boolean().optional().default(false),
  can_view_progress: z.boolean().optional().default(false),
});

export const UpdateCollaboratorPermissionsSchema = z.object({
  user_id: z.string().uuid('Identificador de colaborador inválido.'),
  can_edit_drafts: z.boolean().optional(),
  can_manage_tasks: z.boolean().optional(),
  can_view_progress: z.boolean().optional(),
});

export const DeleteCollaboratorSchema = z.object({
  user_id: z.string().uuid('Identificador de colaborador inválido.'),
});

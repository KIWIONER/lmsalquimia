import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedSession } from '@/lib/auth/sessionAuth';

export type BolaAccessLevel = 'admin' | 'owner' | 'collaborator';
export type BolaRequiredAction = 'read' | 'write' | 'delete' | 'propose';

export interface AsignaturaRow {
  id: string;
  tenant_id: string;
  slug: string;
  nombre: string;
  owner_id: string;
}

export interface DocumentOwnershipRow {
  id: string;
  nombre: string | null;
  carpeta: string | null;
  estado: string | null;
  s3_key: string | null;
  tenant_id: string;
  owner_id: string;
  asignatura_id: string;
}

export type AsignaturaAccessResult =
  | { ok: true; level: BolaAccessLevel; asignatura: AsignaturaRow }
  | { ok: false; response: NextResponse };

export type DocumentAccessResult =
  | { ok: true; level: BolaAccessLevel; document: DocumentOwnershipRow }
  | { ok: false; response: NextResponse };

/**
 * Resuelve el tenant_id autoritativo del usuario desde lmsalquimia.profiles (server-side).
 * Nunca confía en tenant_id enviado desde el cliente.
 */
export async function resolveUserTenantId(
  supabaseAdmin: SupabaseClient,
  userId: string
): Promise<string> {
  try {
    const { data } = await supabaseAdmin
      .schema('lmsalquimia')
      .from('profiles')
      .select('tenant_id')
      .eq('id', userId)
      .maybeSingle();

    const tenant = typeof data?.tenant_id === 'string' ? data.tenant_id.trim() : '';
    return tenant || 'default';
  } catch {
    return 'default';
  }
}

/**
 * Lista los asignatura_id donde el usuario está asignado como colaborador en el tenant.
 */
export async function getCollaboratorAsignaturaIds(
  supabaseAdmin: SupabaseClient,
  tenantId: string,
  userId: string
): Promise<string[]> {
  const { data } = await supabaseAdmin
    .schema(DB_SCHEMA)
    .from('asignatura_collaborators')
    .select('asignatura_id')
    .eq('tenant_id', tenantId)
    .eq('user_id', userId);

  if (!Array.isArray(data)) return [];
  return data
    .map((row) => (typeof row?.asignatura_id === 'string' ? row.asignatura_id : ''))
    .filter(Boolean);
}

async function isCollaboratorOnAsignatura(
  supabaseAdmin: SupabaseClient,
  tenantId: string,
  asignaturaId: string,
  userId: string
): Promise<boolean> {
  const { data } = await supabaseAdmin
    .schema(DB_SCHEMA)
    .from('asignatura_collaborators')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('asignatura_id', asignaturaId)
    .eq('user_id', userId)
    .maybeSingle();

  return Boolean(data?.id);
}

function checkLevelPermission(
  level: BolaAccessLevel,
  required: BolaRequiredAction
): NextResponse | null {
  if (required === 'read') return null;

  if (required === 'propose') {
    if (level === 'collaborator') return null;
    return NextResponse.json(
      { error: 'Solo los colaboradores asignados crean propuestas; el owner/admin edita directamente.' },
      { status: 403 }
    );
  }

  if (required === 'write' || required === 'delete') {
    if (level === 'owner' || level === 'admin') return null;
    const message =
      required === 'write'
        ? 'Solo el owner o admin pueden modificar directamente. Como colaborador, envía una propuesta en /api/admin/change-requests.'
        : 'Solo el owner o admin pueden eliminar este recurso.';
    return NextResponse.json({ error: message }, { status: 403 });
  }

  return NextResponse.json({ error: 'Acceso denegado.' }, { status: 403 });
}

/**
 * Valida acceso BOLA sobre una asignatura (`nutricionista.asignaturas`).
 */
export async function assertAsignaturaAccess(
  supabaseAdmin: SupabaseClient,
  session: AuthenticatedSession,
  tenantId: string,
  asignaturaId: string,
  required: BolaRequiredAction
): Promise<AsignaturaAccessResult> {
  const { data, error } = await supabaseAdmin
    .schema(DB_SCHEMA)
    .from('asignaturas')
    .select('id, tenant_id, slug, nombre, owner_id')
    .eq('id', asignaturaId)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (error || !data) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Asignatura no encontrada.' }, { status: 404 }),
    };
  }

  const asignatura = data as AsignaturaRow;
  let level: BolaAccessLevel | null = null;

  if (session.role === 'admin') {
    level = 'admin';
  } else if (asignatura.owner_id === session.userId) {
    level = 'owner';
  } else if (await isCollaboratorOnAsignatura(supabaseAdmin, tenantId, asignatura.id, session.userId)) {
    level = 'collaborator';
  }

  if (!level) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tienes permisos sobre esta asignatura.' },
        { status: 403 }
      ),
    };
  }

  const denied = checkLevelPermission(level, required);
  if (denied) return { ok: false, response: denied };

  return { ok: true, level, asignatura };
}

/**
 * Valida acceso BOLA sobre un documento (`nutricionista.documentos`).
 */
export async function assertDocumentAccess(
  supabaseAdmin: SupabaseClient,
  session: AuthenticatedSession,
  tenantId: string,
  documentId: string,
  required: BolaRequiredAction
): Promise<DocumentAccessResult> {
  const { data, error } = await supabaseAdmin
    .schema(DB_SCHEMA)
    .from('documentos')
    .select('id, nombre, carpeta, estado, s3_key, tenant_id, owner_id, asignatura_id')
    .eq('id', documentId)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (error || !data) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Documento no encontrado.' }, { status: 404 }),
    };
  }

  const document = data as DocumentOwnershipRow;
  let level: BolaAccessLevel | null = null;

  if (session.role === 'admin') {
    level = 'admin';
  } else if (document.owner_id === session.userId) {
    level = 'owner';
  } else if (
    document.asignatura_id &&
    (await isCollaboratorOnAsignatura(supabaseAdmin, tenantId, document.asignatura_id, session.userId))
  ) {
    level = 'collaborator';
  }

  if (!level) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tienes permisos sobre este documento.' },
        { status: 403 }
      ),
    };
  }

  const denied = checkLevelPermission(level, required);
  if (denied) return { ok: false, response: denied };

  return { ok: true, level, document };
}

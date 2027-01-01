import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { getS3BucketName, getS3Client } from '@/lib/aws/clients';
import { resolveStrictTenantId, type TaskAttachmentDTO } from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

/**
 * GET /api/tasks/[id]/attachments/download?key=...
 * Devuelve una URL firmada temporal tras verificar sesión, `tenant_id` y acceso a la tarea.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  const { id: taskId } = await context.params;
  const key = new URL(request.url).searchParams.get('key')?.trim() || '';
  if (!taskId || !key) {
    return NextResponse.json({ error: 'Parámetros de descarga inválidos.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const { data: task, error: taskError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .select('id, tenant_id, created_by, assigned_to, origin, attachments')
      .eq('id', taskId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (taskError) throw taskError;
    if (!task) {
      return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 });
    }

    const isStaff = session.role === 'teacher' || session.role === 'admin';
    const hasStudentAccess =
      task.created_by === session.userId ||
      task.assigned_to === session.userId ||
      (task.origin === 'teacher' && task.assigned_to === null);

    if (!isStaff && !hasStudentAccess) {
      return NextResponse.json(
        { error: 'No tienes permiso para descargar adjuntos de esta tarea.' },
        { status: 403 }
      );
    }

    const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const expectedPrefix = `${safeTenant}/tasks/${safeTask}/`;
    const attachments = Array.isArray(task.attachments)
      ? (task.attachments as TaskAttachmentDTO[])
      : [];
    const match = attachments.find((a) => a.key === key);

    if (!key.startsWith(expectedPrefix) || !match) {
      return NextResponse.json({ error: 'Adjunto no encontrado.' }, { status: 404 });
    }

    const bucket = getS3BucketName();
    const s3 = getS3Client();
    const url = await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: bucket,
        Key: match.key,
        ResponseContentDisposition: `attachment; filename="${match.filename.replace(/"/g, '')}"`,
      }),
      { expiresIn: 300 }
    );

    return NextResponse.json(
      { success: true, url, filename: match.filename },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks/[id]/attachments/download [GET]');
    logger.error('Task Attachment Download GET Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo generar el enlace de descarga.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

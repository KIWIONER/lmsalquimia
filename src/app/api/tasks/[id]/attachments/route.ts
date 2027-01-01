import { DB_SCHEMA } from '@/lib/supabase/schema';
import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { ADMIN_PANEL_ROLES, requireRole } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { getS3BucketName, getS3Client } from '@/lib/aws/clients';
import {
  buildTaskAttachmentS3Key,
  getEditableSubjectsForUser,
  resolveStrictTenantId,
  validateTaskAttachmentMeta,
  type TaskAttachmentDTO,
} from '@/lib/domain/tasks';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

/**
 * POST /api/tasks/[id]/attachments
 * Sube adjuntos docentes a S3 bajo `{tenant_id}/tasks/{task_id}/` (sin ingesta RAG).
 * Solo `teacher` editor de la asignatura o `admin` aprobado del mismo `tenant_id`.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(request, ADMIN_PANEL_ROLES, {
    unauthorizedMessage: 'No autorizado',
    forbiddenMessage: 'Solo docentes o administradores aprobados pueden adjuntar archivos.',
  });
  if (!auth.ok) return auth.response;

  const { id: taskId } = await context.params;
  if (!taskId) {
    return NextResponse.json({ error: 'Identificador de tarea inválido.' }, { status: 400 });
  }

  try {
    const supabaseAdmin = getSupabaseAdminClient();
    const tenantId = await resolveStrictTenantId(supabaseAdmin, auth.session.userId);
    if (!tenantId) {
      return NextResponse.json(
        { error: 'Tu cuenta no tiene un centro asignado válido.' },
        { status: 403 }
      );
    }

    const { data: task, error: taskError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .select('id, tenant_id, subject_slug, attachments')
      .eq('id', taskId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (taskError) throw taskError;
    if (!task) {
      return NextResponse.json({ error: 'Tarea no encontrada.' }, { status: 404 });
    }

    if (auth.session.role !== 'admin') {
      const editable = await getEditableSubjectsForUser(supabaseAdmin, {
        userId: auth.session.userId,
        role: 'teacher',
        tenantId,
      });
      if (!editable.some((s) => s.slug === task.subject_slug)) {
        return NextResponse.json(
          { error: 'No tienes permisos de editor sobre la asignatura de esta tarea.' },
          { status: 403 }
        );
      }
    }

    const formData = await request.formData();
    const files = formData
      .getAll('files')
      .concat(formData.get('file') ? [formData.get('file') as File] : [])
      .filter((entry): entry is File => entry instanceof File);

    if (files.length === 0) {
      return NextResponse.json({ error: 'No se recibió ningún archivo.' }, { status: 400 });
    }

    const bucket = getS3BucketName();
    const s3 = getS3Client();
    const uploaded: TaskAttachmentDTO[] = [];

    for (const file of files) {
      const validation = validateTaskAttachmentMeta({
        mimeType: file.type,
        sizeBytes: file.size,
      });
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }

      const key = buildTaskAttachmentS3Key(
        tenantId,
        taskId,
        file.name,
        crypto.randomUUID().slice(0, 8)
      );
      const buffer = Buffer.from(await file.arrayBuffer());

      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: file.type,
        })
      );

      uploaded.push({
        key,
        filename: file.name,
        mime_type: file.type,
        size_bytes: file.size,
      });
    }

    const existingAttachments = Array.isArray(task.attachments)
      ? (task.attachments as TaskAttachmentDTO[])
      : [];
    const nextAttachments = [...existingAttachments, ...uploaded];

    const { error: updateError } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('tasks')
      .update({
        attachments: nextAttachments,
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId)
      .eq('tenant_id', tenantId);

    if (updateError) throw updateError;

    return NextResponse.json({
      success: true,
      uploaded,
      attachments: nextAttachments,
    });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/tasks/[id]/attachments [POST]');
    logger.error('Task Attachments POST Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudieron subir los archivos adjuntos.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

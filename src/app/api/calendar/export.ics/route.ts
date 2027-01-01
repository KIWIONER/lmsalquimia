import { DB_SCHEMA } from '@/lib/supabase/schema';
import { NextResponse, type NextRequest } from 'next/server';
import { getAuthenticatedSession } from '@/lib/auth/sessionAuth';
import { getSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveStrictTenantId } from '@/lib/domain/tasks';
import { generateIcsCalendar, type CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import { createRequestLogger } from '@/lib/shared/logger';
import { getErrorMessage } from '@/lib/shared/errors';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await getAuthenticatedSession(request);
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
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

    const { data, error } = await supabaseAdmin
      .schema(DB_SCHEMA)
      .from('calendar_events')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('starts_at', { ascending: true });

    if (error) throw error;

    const events = (data ?? []) as CalendarEventRecord[];
    const ics = generateIcsCalendar(events, { calendarName: 'Alquimia LMS' });

    return new NextResponse(ics, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'attachment; filename="alquimia-calendario.ics"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    const logger = createRequestLogger('/api/calendar/export.ics [GET]');
    logger.error('Calendar Export ICS Error', { error: getErrorMessage(err) });
    return NextResponse.json(
      { error: 'No se pudo exportar el calendario.', correlation_id: logger.correlationId },
      { status: 500 }
    );
  }
}

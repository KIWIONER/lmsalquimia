export interface CalendarEventRecord {
  id: string;
  tenant_id: string;
  title: string;
  description?: string | null;
  event_type: 'exam' | 'deadline' | 'class' | 'study';
  starts_at: string;
  ends_at?: string | null;
  task_id?: string | null;
  ics_uid: string;
  ics_sequence: number;
  is_cancelled: boolean;
  updated_at?: string;
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function formatIcsUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return formatIcsUtcTimestamp(new Date().toISOString());
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

/**
 * Genera un calendario RFC 5545 válido a partir de eventos persistidos.
 * - `UID`: persistente por evento (`ics_uid`).
 * - `SEQUENCE`: incremental en actualizaciones.
 * - `METHOD:CANCEL` + `STATUS:CANCELLED` cuando se exporta un evento cancelado.
 */
export function generateIcsCalendar(
  events: CalendarEventRecord[],
  options?: { calendarName?: string; method?: 'PUBLISH' | 'CANCEL' }
): string {
  const hasCancelledOnly =
    events.length > 0 && events.every((event) => event.is_cancelled === true);
  const method = options?.method ?? (hasCancelledOnly ? 'CANCEL' : 'PUBLISH');
  const calendarName = escapeIcsText(options?.calendarName ?? 'Alquimia LMS');

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Alquimia LMS//Calendar//ES',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    `X-WR-CALNAME:${calendarName}`,
  ];

  for (const event of events) {
    const dtStamp = formatIcsUtcTimestamp(event.updated_at || event.starts_at);
    const dtStart = formatIcsUtcTimestamp(event.starts_at);
    const endIso =
      event.ends_at ||
      new Date(new Date(event.starts_at).getTime() + 60 * 60 * 1000).toISOString();
    const dtEnd = formatIcsUtcTimestamp(endIso);

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${event.ics_uid}`);
    lines.push(`SEQUENCE:${Math.max(0, Number(event.ics_sequence) || 0)}`);
    lines.push(`DTSTAMP:${dtStamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(event.title)}`);
    if (event.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    }
    lines.push(`CATEGORIES:${event.event_type.toUpperCase()}`);
    lines.push(`STATUS:${event.is_cancelled ? 'CANCELLED' : 'CONFIRMED'}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';

export const WEEKDAY_LABELS_ES = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] as const;

export const MONTH_NAMES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
] as const;

export interface MonthGridCell {
  dateKey: string;
  date: Date;
  dayNumber: number;
  isCurrentMonth: boolean;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function toLocalDateKey(input: Date | string): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatMonthYearEs(year: number, monthIndex: number): string {
  const name = MONTH_NAMES_ES[monthIndex] ?? '';
  return `${name} ${year}`;
}

export function formatDayHeadingEs(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const date = new Date(y, m - 1, d);
  const formatted = date.toLocaleDateString('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

const SHORT_MONTH_ES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const;

export function parseLocalDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const date = parseLocalDateKey(dateKey);
  date.setDate(date.getDate() + deltaDays);
  return toLocalDateKey(date);
}

/**
 * Devuelve los 7 días (lunes → domingo) de la semana que contiene `anchorDateKey`.
 */
export function getWeekDays(anchorDateKey: string): MonthGridCell[] {
  const anchor = parseLocalDateKey(anchorDateKey);
  const offsetFromMonday = (anchor.getDay() + 6) % 7;
  const monday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - offsetFromMonday);
  const anchorMonth = anchor.getMonth();
  const anchorYear = anchor.getFullYear();

  const days: MonthGridCell[] = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    days.push({
      dateKey: toLocalDateKey(d),
      date: d,
      dayNumber: d.getDate(),
      isCurrentMonth: d.getFullYear() === anchorYear && d.getMonth() === anchorMonth,
    });
  }
  return days;
}

/**
 * Formatea el rango semanal en español:
 * - Mismo mes/año: `4 – 10 ene 2027`
 * - Distinto mes, mismo año: `28 sep – 4 oct 2026`
 * - Distinto año: `28 dic 2026 – 3 ene 2027`
 */
export function formatWeekRangeEs(weekDays: MonthGridCell[]): string {
  if (weekDays.length === 0) return '';
  const start = weekDays[0].date;
  const end = weekDays[weekDays.length - 1].date;
  const sm = SHORT_MONTH_ES[start.getMonth()] ?? '';
  const em = SHORT_MONTH_ES[end.getMonth()] ?? '';

  if (start.getFullYear() !== end.getFullYear()) {
    return `${start.getDate()} ${sm} ${start.getFullYear()} – ${end.getDate()} ${em} ${end.getFullYear()}`;
  }
  if (start.getMonth() !== end.getMonth()) {
    return `${start.getDate()} ${sm} – ${end.getDate()} ${em} ${end.getFullYear()}`;
  }
  return `${start.getDate()} – ${end.getDate()} ${em} ${end.getFullYear()}`;
}

export function toDateTimeLocalInputValue(
  dateKey: string,
  hour = 10,
  minute = 0
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  return `${dateKey}T${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Construye una cuadrícula mensual completa (35 o 42 celdas) empezando en lunes.
 */
export function buildMonthGrid(year: number, monthIndex: number): MonthGridCell[] {
  const firstOfMonth = new Date(year, monthIndex, 1);
  // JS: 0=Dom..6=Sáb -> convertir a 0=Lun..6=Dom
  const leadingOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const totalCells = Math.ceil((leadingOffset + daysInMonth) / 7) * 7;

  const cells: MonthGridCell[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const dayOffset = i - leadingOffset + 1;
    const cellDate = new Date(year, monthIndex, dayOffset);
    cells.push({
      dateKey: toLocalDateKey(cellDate),
      date: cellDate,
      dayNumber: cellDate.getDate(),
      isCurrentMonth:
        cellDate.getFullYear() === year && cellDate.getMonth() === monthIndex,
    });
  }

  return cells;
}

export function groupEventsByDateKey(
  events: CalendarEventRecord[]
): Record<string, CalendarEventRecord[]> {
  const map: Record<string, CalendarEventRecord[]> = {};
  for (const event of events) {
    const key = toLocalDateKey(event.starts_at);
    if (!key) continue;
    if (!map[key]) map[key] = [];
    map[key].push(event);
  }
  for (const key of Object.keys(map)) {
    map[key].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  }
  return map;
}

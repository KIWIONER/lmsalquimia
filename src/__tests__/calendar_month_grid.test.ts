import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';
import {
  addDaysToDateKey,
  buildMonthGrid,
  formatDayHeadingEs,
  formatMonthYearEs,
  formatWeekRangeEs,
  getWeekDays,
  groupEventsByDateKey,
  toDateTimeLocalInputValue,
  WEEKDAY_LABELS_ES,
} from '@/lib/calendar/monthGrid';

describe('Calendario mensual · monthGrid (lunes primero)', () => {
  it('inicia la semana en lunes y genera celdas completas de 7 columnas', () => {
    expect(WEEKDAY_LABELS_ES).toEqual(['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']);

    // Enero 2027 empieza en viernes -> el primer lunes de la cuadrícula es 2026-12-28
    const jan2027 = buildMonthGrid(2027, 0);
    expect(jan2027.length % 7).toBe(0);
    expect(jan2027[0].dateKey).toBe('2026-12-28');
    expect(jan2027[0].isCurrentMonth).toBe(false);
    expect(jan2027[4].dateKey).toBe('2027-01-01');
    expect(jan2027[4].isCurrentMonth).toBe(true);
    expect(formatMonthYearEs(2027, 0)).toBe('Enero 2027');
  });

  it('coloca cada evento en su fecha exacta y formatea starts_at para el modal', () => {
    const events: CalendarEventRecord[] = [
      {
        id: 'e1',
        tenant_id: 'tenant-a',
        title: 'Examen Parcial',
        event_type: 'exam',
        starts_at: '2027-01-15T10:30:00',
        ics_uid: 'e1@alquimia-lms',
        ics_sequence: 0,
        is_cancelled: false,
      },
      {
        id: 'e2',
        tenant_id: 'tenant-a',
        title: 'Entrega Práctica',
        event_type: 'deadline',
        starts_at: '2027-01-15T18:00:00',
        ics_uid: 'e2@alquimia-lms',
        ics_sequence: 0,
        is_cancelled: false,
      },
    ];

    const grouped = groupEventsByDateKey(events);
    expect(grouped['2027-01-15']).toHaveLength(2);
    expect(grouped['2027-01-15'][0].title).toBe('Examen Parcial');
    expect(toDateTimeLocalInputValue('2027-01-15', 10, 0)).toBe('2027-01-15T10:00');
  });

  it('calcula la semana empezando en lunes incluso en cambio de año y formatea el rango', () => {
    const crossYear = getWeekDays('2026-12-31');
    expect(crossYear).toHaveLength(7);
    expect(crossYear[0].dateKey).toBe('2026-12-28');
    expect(crossYear[6].dateKey).toBe('2027-01-03');
    expect(formatWeekRangeEs(crossYear)).toBe('28 dic 2026 – 3 ene 2027');

    const sameMonth = getWeekDays('2027-01-06');
    expect(sameMonth[0].dateKey).toBe('2027-01-04');
    expect(sameMonth[6].dateKey).toBe('2027-01-10');
    expect(formatWeekRangeEs(sameMonth)).toBe('4 – 10 ene 2027');

    expect(addDaysToDateKey('2026-12-31', 7)).toBe('2027-01-07');
    expect(formatDayHeadingEs('2026-12-31')).toBe('Jueves, 31 de diciembre de 2026');
  });

  it('CalendarWorkspace expone conmutador Mes/Semana/Lista, detalle del día y accesibilidad', () => {
    const workspaceSource = readFileSync(
      resolve(process.cwd(), 'src/components/calendar/CalendarWorkspace.tsx'),
      'utf8'
    );
    const dayDetailSource = readFileSync(
      resolve(process.cwd(), 'src/components/calendar/CalendarDayDetail.tsx'),
      'utf8'
    );
    const source = `${workspaceSource}\n${dayDetailSource}`;
    expect(source).toContain("useState<'month' | 'week' | 'list'>('month')");
    expect(source).toContain('Semana anterior');
    expect(source).toContain('Semana siguiente');
    expect(source).toContain('Mes anterior');
    expect(source).toContain('Mes siguiente');
    expect(source).toContain('Evento este día');
    expect(source).toContain('Exportar ICS');
    expect(source).toContain('Añadir Evento');
  });
});

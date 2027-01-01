import type { CalendarEventRecord } from '@/lib/calendar/icsGenerator';

export const CALENDAR_TYPE_META: Record<
  CalendarEventRecord['event_type'],
  { label: string; chipCls: string; dotCls: string; badgeCls: string }
> = {
  exam: {
    label: 'Examen',
    chipCls: 'bg-rose-100 text-rose-900 border-rose-200',
    dotCls: 'bg-rose-500',
    badgeCls: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  deadline: {
    label: 'Entrega',
    chipCls: 'bg-amber-100 text-amber-900 border-amber-200',
    dotCls: 'bg-amber-500',
    badgeCls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  class: {
    label: 'Clase',
    chipCls: 'bg-sky-100 text-sky-900 border-sky-200',
    dotCls: 'bg-sky-500',
    badgeCls: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  study: {
    label: 'Estudio',
    chipCls: 'bg-emerald-100 text-emerald-900 border-emerald-200',
    dotCls: 'bg-emerald-500',
    badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

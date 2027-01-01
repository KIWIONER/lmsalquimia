import type { TaskStatus } from '@/lib/domain/tasks';

export interface StudentOption {
  id: string;
  full_name: string;
  email: string;
}

export const KANBAN_COLUMNS: Array<{ id: TaskStatus; label: string; accent: string }> = [
  { id: 'pending', label: 'Pendiente', accent: 'border-t-slate-400' },
  { id: 'in_progress', label: 'En curso', accent: 'border-t-sky-500' },
  { id: 'submitted', label: 'Entregada', accent: 'border-t-amber-500' },
  { id: 'graded', label: 'Corregida', accent: 'border-t-emerald-500' },
];

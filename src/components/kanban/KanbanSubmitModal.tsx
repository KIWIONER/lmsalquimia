'use client';

import React from 'react';
import { X } from 'lucide-react';
import type { TaskDTO } from '@/lib/domain/tasks';

interface KanbanSubmitModalProps {
  task: TaskDTO;
  submissionText: string;
  submissionUrl: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onTextChange: (val: string) => void;
  onUrlChange: (val: string) => void;
}

export function KanbanSubmitModal({
  task,
  submissionText,
  submissionUrl,
  submitting,
  onClose,
  onSubmit,
  onTextChange,
  onUrlChange,
}: KanbanSubmitModalProps) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-slate-900">Entregar tarea</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal"
            className="p-1 rounded-lg hover:bg-slate-100"
          >
            <X size={16} />
          </button>
        </div>
        <p className="text-xs font-semibold text-slate-600">{task.title}</p>
        <textarea
          value={submissionText}
          onChange={(e) => onTextChange(e.target.value)}
          rows={4}
          placeholder="Escribe tu respuesta o comentario de entrega..."
          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
        />
        <input
          type="url"
          value={submissionUrl}
          onChange={(e) => onUrlChange(e.target.value)}
          placeholder="https://enlace-a-tu-documento (opcional)"
          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting || (!submissionText.trim() && !submissionUrl.trim())}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
          >
            {submitting ? 'Enviando...' : 'Confirmar entrega'}
          </button>
        </div>
      </form>
    </div>
  );
}

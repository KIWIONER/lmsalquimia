'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Languages,
  ListTree,
  RefreshCw,
  Sparkles,
  Table2,
  Wand2,
  X,
} from 'lucide-react';
import { normalizeCardContent } from '@/lib/domain/codeFormatter';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';
import type { AdminCard } from '../types';

export type RefineAction =
  | 'fix_ocr'
  | 'translate_es'
  | 'repair_table'
  | 'organize_headings'
  | 'custom';

export interface RefineVerification {
  diff_ok: boolean;
  missing_in_output: string[];
  invented_in_output: string[];
  errors: string[];
  src_tables: number;
  out_tables: number;
  table_structure_preserved: boolean;
  language_is_spanish: boolean;
  language_retried: boolean;
  ocr_score_before: number;
  ocr_score_after: number;
  ocr_needs_review: boolean;
  needs_review: boolean;
  warnings: string[];
}

interface RefineProposal {
  titulo: string;
  contenido: string;
  verification: RefineVerification | null;
  provider?: string;
  model?: string;
  isLocalOnly?: boolean;
}

interface RefineCardModalProps {
  isOpen: boolean;
  documentoId: string | null;
  card: AdminCard | null;
  onClose: () => void;
  onApply: (cardId: string, fields: Partial<AdminCard>) => void;
}

const QUICK_ACTIONS: Array<{ id: Exclude<RefineAction, 'custom'>; label: string; icon: React.ReactNode }> = [
  { id: 'fix_ocr', label: 'Corregir OCR y redacción', icon: <Wand2 size={13} aria-hidden="true" /> },
  { id: 'translate_es', label: 'Traducir a castellano', icon: <Languages size={13} aria-hidden="true" /> },
  { id: 'repair_table', label: 'Convertir / reparar tabla GFM', icon: <Table2 size={13} aria-hidden="true" /> },
  { id: 'organize_headings', label: 'Ordenar títulos (## / ###)', icon: <ListTree size={13} aria-hidden="true" /> },
];

export function RefineCardModal({
  isOpen,
  documentoId,
  card,
  onClose,
  onApply,
}: RefineCardModalProps) {
  const [instruction, setInstruction] = useState('');
  const [selectedAction, setSelectedAction] = useState<RefineAction>('fix_ocr');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<RefineProposal | null>(null);

  useEffect(() => {
    if (isOpen) {
      setProposal(null);
      setError(null);
      setInstruction('');
      setSelectedAction('fix_ocr');
    }
  }, [isOpen, card?.id]);

  if (!isOpen || !card) return null;

  const runRefine = async (action: RefineAction) => {
    if (!documentoId || loading) return;
    setSelectedAction(action);
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/admin/cards/refine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documento_id: documentoId,
          card_id: card.id,
          titulo: card.titulo || 'Sección',
          contenido: card.contenido || '',
          action,
          ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setError(formatApiErrorForDisplay(parsed));
        return;
      }
      const data = await response.json();
      setProposal({
        titulo: String(data.titulo ?? card.titulo),
        contenido: String(data.contenido ?? card.contenido),
        verification: data.verification ?? null,
        provider: data.provider,
        model: data.model,
        isLocalOnly: false,
      });
    } catch {
      setError('No se pudo conectar con el servicio de refinamiento.');
    } finally {
      setLoading(false);
    }
  };

  const runLocalCleanup = () => {
    const cleaned = normalizeCardContent(card.contenido || '');
    setError(null);
    setProposal({
      titulo: card.titulo,
      contenido: cleaned,
      verification: null,
      isLocalOnly: true,
    });
  };

  const handleApplyProposal = () => {
    if (!proposal) return;
    const fields: Partial<AdminCard> = {
      titulo: proposal.titulo,
      contenido: proposal.contenido,
    };
    if (proposal.verification) {
      fields.needs_review = proposal.verification.needs_review;
      fields.ocr_needs_review = proposal.verification.ocr_needs_review;
      fields.ocr_quality_score = proposal.verification.ocr_score_after;
    }
    onApply(card.id, fields);
    onClose();
  };

  const v = proposal?.verification ?? null;
  const hasNumericalAlert = Boolean(v && !v.diff_ok);

  return (
    <div
      className="fixed inset-0 z-[200] bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Perfeccionar tarjeta con IA"
    >
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Cabecera */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/70">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-black text-slate-900 flex items-center gap-2">
              <Sparkles size={16} className="text-medical-green-600 shrink-0" aria-hidden="true" />
              Perfeccionar tarjeta con IA
            </h2>
            <p className="text-xs text-slate-500 truncate mt-0.5">{card.titulo}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar modal de refinamiento"
            className="p-1.5 rounded-xl hover:bg-slate-200/70 text-slate-500"
          >
            <X size={16} />
          </button>
        </div>

        {/* Cuerpo */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Acciones rápidas */}
          <div className="flex flex-wrap gap-2">
            {QUICK_ACTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={loading || !documentoId}
                onClick={() => void runRefine(item.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all disabled:opacity-50 ${
                  selectedAction === item.id && proposal && !proposal.isLocalOnly
                    ? 'bg-medical-green-600 text-white border-medical-green-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-medical-green-400 hover:bg-medical-green-50'
                }`}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={runLocalCleanup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              Limpieza rápida local
            </button>
          </div>

          {/* Prompt libre del docente */}
          <div className="space-y-1.5">
            <label htmlFor="refine-instruction" className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Instrucción específica (opcional, máx. 500 caracteres)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <textarea
                id="refine-instruction"
                value={instruction}
                maxLength={500}
                rows={2}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="Ej.: Convierte la lista de minerales en una tabla GFM con columnas Mineral | Función | Fuente."
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-medical-green-500/20 focus:border-medical-green-500"
              />
              <button
                type="button"
                disabled={loading || !documentoId || !instruction.trim()}
                onClick={() => void runRefine('custom')}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-50 shrink-0"
              >
                {loading ? <RefreshCw size={13} className="animate-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
                {loading ? 'Refinando...' : 'Refinar'}
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 text-rose-800 px-3.5 py-2.5 text-xs font-medium flex items-center gap-2">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Badges de verificación */}
          {proposal && (
            <div className="space-y-3">
              {proposal.isLocalOnly ? (
                <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2 text-xs text-slate-600">
                  Propuesta generada con limpieza regex local (sin llamada al LLM).
                </div>
              ) : (
                v && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border ${
                        v.language_is_spanish
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {v.language_is_spanish ? <CheckCircle2 size={12} aria-hidden="true" /> : <AlertTriangle size={12} aria-hidden="true" />}
                      Idioma: {v.language_is_spanish ? 'ES' : 'Revisar'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border ${
                        v.table_structure_preserved
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      Tablas: {v.src_tables} → {v.out_tables}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border ${
                        !v.ocr_needs_review
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      OCR: {v.ocr_score_before.toFixed(2)} → {v.ocr_score_after.toFixed(2)}
                    </span>
                    {v.language_retried && (
                      <span className="px-2.5 py-1 rounded-full border bg-sky-50 text-sky-800 border-sky-200">
                        Reintento idioma
                      </span>
                    )}
                    {proposal.model && (
                      <span className="text-slate-400 font-medium ml-auto">
                        {proposal.provider} · {proposal.model}
                      </span>
                    )}
                  </div>
                )
              )}

              {hasNumericalAlert && v && (
                <div role="alert" className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    Aviso numérico: revisa antes de aplicar
                  </div>
                  {v.missing_in_output.length > 0 && (
                    <p>Cifras/unidades ausentes en propuesta: <strong>{v.missing_in_output.join(', ')}</strong></p>
                  )}
                  {v.invented_in_output.length > 0 && (
                    <p>Cifras/unidades nuevas en propuesta: <strong>{v.invented_in_output.join(', ')}</strong></p>
                  )}
                </div>
              )}

              {/* Vista Antes / Después */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    Antes
                  </div>
                  <div className="text-xs font-bold text-slate-800">{card.titulo}</div>
                  <pre className="text-[11px] font-mono text-slate-600 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                    {card.contenido}
                  </pre>
                </div>

                <div className="rounded-xl border border-medical-green-200 bg-emerald-50/30 p-3 space-y-2">
                  <div className="text-[10px] font-black uppercase tracking-wider text-medical-green-700">
                    Después (propuesta)
                  </div>
                  <div className="text-xs font-bold text-slate-900">{proposal.titulo}</div>
                  <pre className="text-[11px] font-mono text-slate-800 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                    {proposal.contenido}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Pie de acciones */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600 hover:bg-slate-100"
          >
            Descartar
          </button>

          {proposal && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loading || !documentoId}
                onClick={() => void runRefine(instruction.trim() ? 'custom' : selectedAction)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <RefreshCw size={13} aria-hidden="true" />
                Ajustar prompt y reintentar
              </button>
              <button
                type="button"
                onClick={handleApplyProposal}
                className={`px-4 py-2 rounded-xl text-xs font-bold text-white transition-colors ${
                  hasNumericalAlert
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-medical-green-600 hover:bg-medical-green-700'
                }`}
              >
                {hasNumericalAlert ? 'Aplicar igualmente' : 'Aplicar'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

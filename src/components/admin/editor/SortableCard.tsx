'use client';

import React from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import ReactMarkdown from 'react-markdown';
import { defaultRemarkPlugins, defaultRehypePlugins } from '@/lib/domain/markdownPlugins';
import RichCardEditor from '../RichCardEditor';
import { extractOcrBadgeInfo, formatOcrBadgeTooltip } from '@/lib/domain/ocrQuality';
import type { Editor } from '@tiptap/react';
import type { AdminCard, PreviewMode } from './types';

export interface SortableCardProps {
  t: AdminCard;
  index: number;
  selectedCardId: string | null;
  setSelectedCardId: (id: string) => void;
  updateLocalTarjeta: (id: string, fields: Partial<AdminCard>) => void;
  deleteTarjeta: (id: string) => void;
  onRefineCardWithIA: (id: string) => void;
  previewModes: Record<string, PreviewMode>;
  setPreviewModes: React.Dispatch<React.SetStateAction<Record<string, PreviewMode>>>;
  activeEditorRef: React.MutableRefObject<Editor | null>;
  setActiveEditorState: (editor: Editor | null) => void;
  isCollapsed: boolean;
  toggleCollapse: (id: string) => void;
}

export const SortableCard = React.forwardRef<HTMLDivElement, SortableCardProps>(
  (
    {
      t,
      index,
      selectedCardId,
      setSelectedCardId,
      updateLocalTarjeta,
      deleteTarjeta,
      onRefineCardWithIA,
      previewModes,
      setPreviewModes,
      activeEditorRef,
      setActiveEditorState,
      isCollapsed,
      toggleCollapse,
    },
    ref
  ) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
      useSortable({ id: t.id });
    const style: React.CSSProperties = {
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.5 : 1,
      position: 'relative',
      zIndex: 1,
    };
    const titleRef = React.useRef<HTMLTextAreaElement | null>(null);
    const markdownRef = React.useRef<HTMLTextAreaElement | null>(null);

    const resizeTextarea = (el: HTMLTextAreaElement | null) => {
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };

    React.useEffect(() => {
      resizeTextarea(titleRef.current);
    }, [t.titulo]);

    React.useEffect(() => {
      if (previewModes[t.id] === 'markdown' && !isCollapsed) {
        resizeTextarea(markdownRef.current);
      }
    }, [t.contenido, previewModes, t.id, isCollapsed]);

    return (
      <div
        ref={setNodeRef}
        style={style}
        className="group/card relative scroll-mt-6"
        id={`card-item-${t.id}`}
      >
        {/* ANCLA PARA SCROLL */}
        <div ref={ref} className="absolute -top-32" id={`card-${t.id}`} />

        <div
          className={`bg-white rounded-[3rem] border-2 transition-all p-12 ${
            selectedCardId === t.id
              ? 'border-medical-green-500 shadow-2xl scale-[1.02]'
              : 'border-slate-50 shadow-sm opacity-90'
          }`}
          onClick={() => setSelectedCardId(t.id)}
        >
          <div className="mb-8 pb-8 border-b border-slate-50">
            <div className="flex items-center justify-between mb-6 gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <div
                  {...attributes}
                  {...listeners}
                  className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black cursor-grab active:cursor-grabbing hover:bg-medical-green-600 transition-colors shrink-0"
                >
                  {index + 1}
                </div>
                {t.needs_review ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateLocalTarjeta(t.id, { needs_review: false });
                    }}
                    className="px-2.5 py-1 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 text-[9px] font-black uppercase tracking-wider transition-all shadow-2xs"
                    title="Haz clic cuando hayas revisado esta tarjeta contra el PDF"
                  >
                    Pendiente · Verificar ✓
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      updateLocalTarjeta(t.id, { needs_review: true });
                    }}
                    className="px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[9px] font-bold uppercase tracking-wider transition-all"
                    title="Tarjeta verificada (clic para volver a marcar como pendiente)"
                  >
                    Verificada ✓
                  </button>
                )}
                {(() => {
                  const ocr = extractOcrBadgeInfo(t);
                  if (!ocr.needsReview) return null;
                  const tooltip = formatOcrBadgeTooltip(ocr);
                  return (
                    <span
                      role="note"
                      title={tooltip}
                      aria-label={`Revisar OCR. ${tooltip}`}
                      className="px-2.5 py-1 rounded-xl bg-amber-100 border border-amber-300 text-amber-900 text-[9px] font-black uppercase tracking-wider shrink-0"
                    >
                      Revisar OCR
                    </span>
                  );
                })()}
              </div>

              <div className="flex items-center gap-3">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onRefineCardWithIA(t.id);
                  }}
                  className="p-2 rounded-xl border border-slate-100 bg-slate-50 text-medical-green-600 hover:bg-medical-green-500 hover:text-white transition-all shadow-sm"
                  title="Perfeccionar con IA"
                >
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="2.5"
                  >
                    <path d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCollapse(t.id);
                  }}
                  className={`p-2 rounded-xl border transition-all ${
                    isCollapsed
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-400 border-slate-100 hover:border-slate-300'
                  }`}
                >
                  <svg
                    className={`h-5 w-5 transition-transform ${isCollapsed ? '' : 'rotate-180'}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="3"
                  >
                    <path d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/70">
                  {(['editor', 'markdown', 'preview'] as const).map((mode) => {
                    const currentMode =
                      previewModes[t.id] === true ? 'preview' : previewModes[t.id] || 'editor';
                    const isActiveMode = currentMode === mode;
                    const label =
                      mode === 'editor' ? 'Editor' : mode === 'markdown' ? 'Markdown' : 'Preview';
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPreviewModes((p) => ({ ...p, [t.id]: mode }));
                        }}
                        className={`text-[10px] font-black px-3 py-1.5 rounded-lg transition-all uppercase tracking-wider ${
                          isActiveMode
                            ? 'bg-slate-900 text-white shadow-sm'
                            : 'text-slate-500 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteTarjeta(t.id);
                  }}
                  className="p-2 text-slate-300 hover:text-red-500 transition-colors"
                >
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                    />
                  </svg>
                </button>
              </div>
            </div>

            <textarea
              ref={titleRef}
              value={t.titulo || ''}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                updateLocalTarjeta(t.id, { titulo: e.target.value });
                resizeTextarea(e.target);
              }}
              rows={1}
              className="w-full bg-transparent border-none focus:outline-none font-bold text-2xl text-slate-800 leading-tight py-2 resize-none overflow-hidden"
              placeholder="Título del tema..."
              onFocus={(e: React.FocusEvent<HTMLTextAreaElement>) => resizeTextarea(e.target)}
            />
          </div>

          {!isCollapsed && (
            <div className="select-text min-h-[300px] animate-in fade-in slide-in-from-top-4 duration-500">
              {previewModes[t.id] === true || previewModes[t.id] === 'preview' ? (
                <div className="prose prose-slate max-w-none card-preview">
                  <ReactMarkdown
                    remarkPlugins={defaultRemarkPlugins}
                    rehypePlugins={defaultRehypePlugins}
                  >
                    {t.contenido}
                  </ReactMarkdown>
                </div>
              ) : previewModes[t.id] === 'markdown' ? (
                <textarea
                  ref={markdownRef}
                  value={`## ${t.titulo || ''}\n\n${t.contenido || ''}`}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                    const raw = e.target.value;
                    const match = raw.match(/^\s*#{1,6}[ \t]+([^\n]*)(?:\n{1,2}([\s\S]*))?$/);
                    if (match) {
                      updateLocalTarjeta(t.id, {
                        titulo: match[1],
                        contenido: match[2] ?? '',
                      });
                    } else {
                      updateLocalTarjeta(t.id, { contenido: raw });
                    }
                    resizeTextarea(e.target);
                  }}
                  onFocus={(e: React.FocusEvent<HTMLTextAreaElement>) => {
                    setSelectedCardId(t.id);
                    resizeTextarea(e.target);
                  }}
                  spellCheck={false}
                  rows={4}
                  className="w-full min-h-[200px] p-5 rounded-2xl bg-slate-50 border border-slate-200 font-mono text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-medical-green-500 resize-none overflow-hidden"
                  placeholder="## Título del tema..."
                />
              ) : (
                <RichCardEditor
                  content={t.contenido}
                  onChange={(val: string) => updateLocalTarjeta(t.id, { contenido: val })}
                  onFocus={() => setSelectedCardId(t.id)}
                  activeEditorRef={activeEditorRef}
                  setActiveEditorState={setActiveEditorState}
                />
              )}
            </div>
          )}
        </div>
      </div>
    );
  }
);

SortableCard.displayName = 'SortableCard';

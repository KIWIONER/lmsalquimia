'use client';

import React from 'react';
import type { Editor } from '@tiptap/react';
import { DndContext, type SensorDescriptor, type SensorOptions } from '@dnd-kit/core';
import { arrayMove, SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { PdfCanvasViewer, resolvePdfViewerUrl } from '@/components/pdf/PdfCanvasViewer';
import { SortableCard } from '../SortableCard';
import type {
  ActiveJob,
  AdminCard,
  AdminDocument,
  NavLevel,
  PreviewMode,
  ResizingMode,
} from '../types';

interface CardPreviewPaneProps {
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  setNavLevel: (level: NavLevel) => void;
  selectedFolder: string | null;
  selectedDoc: AdminDocument | null;
  tarjetas: AdminCard[];
  setTarjetas: React.Dispatch<React.SetStateAction<AdminCard[]>>;
  selectedCardId: string | null;
  setSelectedCardId: React.Dispatch<React.SetStateAction<string | null>>;
  selectedBulkIds: Set<string>;
  isPublishing: boolean;
  isProcessing: boolean;
  activeJob: ActiveJob | null;
  setActiveJob: (job: ActiveJob | null) => void;
  pdfSyncEnabled: boolean;
  togglePdfSync: (val?: boolean) => void;
  showPdf: boolean;
  setShowPdf: (show: boolean) => void;
  pdfWidth: number;
  resizingMode: ResizingMode;
  onStartResizing: (mode: Exclude<ResizingMode, null>, e: React.MouseEvent) => void;
  collapsedCards: Set<string>;
  toggleCollapse: (id: string) => void;
  onToggleCollapseAll: () => void;
  previewModes: Record<string, PreviewMode>;
  setPreviewModes: React.Dispatch<React.SetStateAction<Record<string, PreviewMode>>>;
  activeEditorRef: React.MutableRefObject<Editor | null>;
  setActiveEditorState: React.Dispatch<React.SetStateAction<Editor | null>>;
  cardRefs: React.MutableRefObject<Record<string, HTMLElement | null>>;
  sensors: SensorDescriptor<SensorOptions>[];
  onVerifyBulk: () => void;
  onPublishDocument: () => void;
  onUnpublishDocument: () => void;
  onSelectCard: (id: string) => void;
  onUpdateLocalTarjeta: (id: string, fields: Partial<AdminCard>) => void;
  onDeleteCard: (id: string) => void;
  onRefineCardWithIA: (id: string) => void;
  onPersistCardOrder: (newTs: AdminCard[]) => Promise<void>;
}

export function CardPreviewPane({
  sidebarOpen,
  setSidebarOpen,
  setNavLevel,
  selectedFolder,
  selectedDoc,
  tarjetas,
  setTarjetas,
  selectedCardId,
  setSelectedCardId,
  selectedBulkIds,
  isPublishing,
  isProcessing,
  activeJob,
  setActiveJob,
  pdfSyncEnabled,
  togglePdfSync,
  showPdf,
  setShowPdf,
  pdfWidth,
  resizingMode,
  onStartResizing,
  collapsedCards,
  toggleCollapse,
  onToggleCollapseAll,
  previewModes,
  setPreviewModes,
  activeEditorRef,
  setActiveEditorState,
  cardRefs,
  sensors,
  onVerifyBulk,
  onPublishDocument,
  onUnpublishDocument,
  onSelectCard,
  onUpdateLocalTarjeta,
  onDeleteCard,
  onRefineCardWithIA,
  onPersistCardOrder,
}: CardPreviewPaneProps) {
  const activeAdminCard = tarjetas.find((t) => t.id === selectedCardId) || tarjetas[0];
  const activeIndex = tarjetas.findIndex((t) => t.id === activeAdminCard?.id);

  return (
    <>
      <div className="flex-1 h-full flex flex-col overflow-hidden bg-[#fdfcfb]">
        <div className="h-14 px-8 border-b border-slate-200/80 flex items-center justify-between bg-white/80 backdrop-blur-md z-[100] shrink-0 gap-6 shadow-sm">
          <div className="flex items-center gap-4 min-w-0">
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="w-9 h-9 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-900 hover:text-white transition-all shadow-sm shrink-0"
              title={sidebarOpen ? 'Ocultar Navegación (Modo Enfoque)' : 'Mostrar Navegación'}
            >
              <svg className={`h-4 w-4 transition-transform ${sidebarOpen ? '' : 'rotate-180'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                <path d="M11 19l-7-7 7-7" />
              </svg>
            </button>
            <div className="flex items-center gap-2 text-xs truncate">
              <button onClick={() => setNavLevel('asignaturas')} className="font-bold text-slate-400 hover:text-medical-green-600 transition-colors truncate">
                Asignaturas
              </button>
              {selectedFolder && (
                <>
                  <span className="text-slate-300 font-bold">/</span>
                  <button onClick={() => setNavLevel('unidades')} className="font-bold text-slate-500 hover:text-medical-green-600 transition-colors truncate">
                    {selectedFolder}
                  </button>
                </>
              )}
              {selectedDoc && (
                <>
                  <span className="text-slate-300 font-bold">/</span>
                  <button onClick={() => setNavLevel('temas')} className="font-black text-slate-800 uppercase tracking-tight hover:text-medical-green-600 transition-colors truncate">
                    {selectedDoc.nombre}
                  </button>
                  <span
                    className={`px-2 py-0.5 rounded-lg text-[9px] font-black uppercase tracking-wider shrink-0 border ${
                      selectedDoc.estado === 'borrador'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    {selectedDoc.estado === 'borrador' ? 'Borrador' : 'Publicado'}
                  </span>
                  {selectedDoc.estado !== 'borrador' && (
                    <button
                      onClick={onUnpublishDocument}
                      disabled={isPublishing}
                      className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-600 hover:text-white text-[10px] font-black uppercase tracking-wider transition-all disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                      title="Volver a estado borrador y ocultar del RAG público"
                    >
                      {isPublishing ? 'Procesando...' : 'Despublicar'}
                    </button>
                  )}
                  {selectedDoc.estado === 'borrador' && (() => {
                    const pendingCount = tarjetas.filter((t) => t.needs_review).length;
                    const verifiedCount = tarjetas.length - pendingCount;
                    const canPublish = tarjetas.length > 0 && pendingCount === 0 && !isPublishing;
                    return (
                      <>
                        <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[9px] font-bold uppercase tracking-wider shrink-0">
                          {verifiedCount}/{tarjetas.length} verificadas
                        </span>
                        {pendingCount > 0 && (
                          <button
                            onClick={onVerifyBulk}
                            className="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white text-[10px] font-black uppercase tracking-wider transition-all shrink-0"
                            title={
                              selectedBulkIds.size > 0
                                ? `Verificar las ${selectedBulkIds.size} tarjetas seleccionadas`
                                : 'Marcar todas las tarjetas como verificadas'
                            }
                          >
                            {selectedBulkIds.size > 0 ? `Verificar (${selectedBulkIds.size})` : 'Verificar todo'}
                          </button>
                        )}
                        <button
                          onClick={onPublishDocument}
                          disabled={!canPublish}
                          className="px-3 py-1 rounded-xl bg-medical-green-600 hover:bg-medical-green-700 text-white text-[10px] font-black uppercase tracking-wider shadow-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                          title={canPublish ? 'Hacer visible para alumnos e indexar en Qdrant' : 'Verifica todas las tarjetas antes de publicar'}
                        >
                          {isPublishing ? 'Publicando...' : 'Publicar'}
                        </button>
                      </>
                    );
                  })()}
                </>
              )}
              {selectedCardId && (
                <>
                  <span className="text-slate-300 font-bold">/</span>
                  <span className="font-bold text-medical-green-700 bg-medical-green-50 border border-medical-green-100 px-2.5 py-0.5 rounded-lg text-[10px] shrink-0">
                    Tema #{tarjetas.findIndex((t) => t.id === selectedCardId) + 1}
                  </span>
                </>
              )}
            </div>
          </div>

          {selectedDoc && tarjetas.length > 0 && (
            <div className="flex items-center gap-3 shrink-0">
              {selectedDoc.url && (
                <button
                  onClick={() => togglePdfSync()}
                  className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 border shadow-sm ${
                    pdfSyncEnabled
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/25'
                      : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                  }`}
                  title={pdfSyncEnabled ? 'Desactivar resaltado automático en PDF' : 'Activar resaltado automático en PDF'}
                >
                  <div className={`w-2 h-2 rounded-full transition-all ${pdfSyncEnabled ? 'bg-emerald-500 shadow-[0_0_8px_#10b981]' : 'bg-slate-400'}`} />
                  <span>{pdfSyncEnabled ? 'Sincronizar PDF: ON' : 'Sincronizar PDF: OFF'}</span>
                </button>
              )}
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/60 p-1 rounded-xl shadow-inner">
                <button
                  disabled={tarjetas.findIndex((t) => t.id === selectedCardId) <= 0}
                  onClick={() => {
                    const idx = tarjetas.findIndex((t) => t.id === selectedCardId);
                    if (idx > 0) onSelectCard(tarjetas[idx - 1].id);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-900 hover:text-white text-[10px] font-black uppercase tracking-wider disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1 shadow-sm"
                >
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M15 19l-7-7 7-7" /></svg>
                  Anterior
                </button>
                <span className="text-[10px] font-black text-slate-500 px-2">
                  {tarjetas.findIndex((t) => t.id === selectedCardId) + 1} / {tarjetas.length}
                </span>
                <button
                  disabled={tarjetas.findIndex((t) => t.id === selectedCardId) >= tarjetas.length - 1}
                  onClick={() => {
                    const idx = tarjetas.findIndex((t) => t.id === selectedCardId);
                    if (idx >= 0 && idx < tarjetas.length - 1) onSelectCard(tarjetas[idx + 1].id);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-900 hover:text-white text-[10px] font-black uppercase tracking-wider disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1 shadow-sm"
                >
                  Siguiente
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M9 5l7 7-7 7" /></svg>
                </button>
              </div>
            </div>
          )}
        </div>

        {activeJob && (
          <div
            className={`px-6 py-2.5 border-b flex items-center justify-between text-xs font-bold ${
              activeJob.status === 'failed'
                ? 'bg-red-50 border-red-200 text-red-700'
                : activeJob.status === 'completed'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  activeJob.status === 'failed'
                    ? 'bg-red-500'
                    : activeJob.status === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-amber-500 animate-pulse'
                }`}
              />
              <span className="truncate">
                {activeJob.status === 'pending' && `Encolando PDF (${activeJob.label})...`}
                {activeJob.status === 'processing' && `Estructurando ${activeJob.label} con IA (4 capas + verificación numérica)...`}
                {activeJob.status === 'completed' && `¡${activeJob.label} estructurado en borrador y listo para revisión!`}
                {activeJob.status === 'failed' && `Error procesando ${activeJob.label}`}
              </span>
            </div>
            <button onClick={() => setActiveJob(null)} className="text-[10px] uppercase tracking-wider opacity-70 hover:opacity-100 ml-4 shrink-0">
              Cerrar
            </button>
          </div>
        )}

        <div className="flex-1 relative flex flex-col overflow-hidden">
          {selectedDoc && (
            <div className="absolute right-0 top-12 z-[220] flex flex-col gap-0.5 pointer-events-none">
              {selectedDoc.url && (
                <button
                  onClick={() => setShowPdf(!showPdf)}
                  className={`pointer-events-auto flex flex-col items-center justify-center gap-1.5 w-12 py-5 rounded-l-2xl border border-r-0 shadow-lg transition-all active:scale-95 group ${
                    showPdf
                      ? 'bg-slate-900 border-slate-900 text-white'
                      : 'bg-medical-green-500 border-medical-green-500 text-white hover:w-14 hover:pl-2'
                  }`}
                  title="Visor PDF"
                >
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                    <path d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    <path d="M9 13h6m-6 4h6m-6-8h1" />
                  </svg>
                  <span className="text-[7px] font-black uppercase tracking-tight">Visor</span>
                </button>
              )}
              <button
                onClick={onToggleCollapseAll}
                className="pointer-events-auto flex flex-col items-center justify-center gap-1.5 w-12 py-5 rounded-l-2xl bg-white border border-r-0 border-slate-100 text-slate-400 hover:text-slate-900 hover:border-slate-300 hover:w-14 hover:pl-2 shadow-md transition-all active:scale-95"
                title={collapsedCards.size === tarjetas.length ? 'Expandir Todo' : 'Colapsar Todo'}
              >
                <svg className={`h-5 w-5 transition-transform duration-300 ${collapsedCards.size === tarjetas.length ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                  <path d="M5 11l7 7 7-7" />
                </svg>
                <span className="text-[7px] font-black uppercase tracking-tight">
                  {collapsedCards.size === tarjetas.length ? 'Abrir' : 'Cerrar'}
                </span>
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-12 custom-scrollbar relative">
            {isProcessing && (
              <div className="absolute inset-0 bg-white/60 backdrop-blur-[2px] z-[200] flex flex-col items-center justify-center animate-in fade-in duration-500">
                <div className="w-24 h-24 rounded-[2.5rem] bg-white shadow-2xl flex items-center justify-center mb-8 border border-slate-100">
                  <div className="w-12 h-12 border-4 border-medical-green-500 border-t-transparent rounded-full animate-spin"></div>
                </div>
                <h3 className="text-xl font-black uppercase tracking-[0.3em] text-slate-800">Alquimizando...</h3>
                <p className="text-slate-400 text-sm mt-4 font-medium italic">La IA está estructurando tu contenido</p>
              </div>
            )}

            {resizingMode === 'nav' && <div className="absolute inset-0 z-[210] cursor-col-resize" />}

            {selectedDoc ? (
              <div className="max-w-4xl mx-auto space-y-16 pb-96">
                <DndContext
                  sensors={sensors}
                  modifiers={[restrictToVerticalAxis]}
                  onDragEnd={async (event) => {
                    const { active, over } = event;
                    if (!over || active.id === over.id) return;
                    const oldIdx = tarjetas.findIndex((t) => t.id === active.id);
                    const newIdx = tarjetas.findIndex((t) => t.id === over.id);
                    const newTs = arrayMove(tarjetas, oldIdx, newIdx);
                    setTarjetas(newTs);
                    await onPersistCardOrder(newTs);
                  }}
                >
                  <SortableContext items={tarjetas.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                    {tarjetas.map((t, i) => (
                      <SortableCard
                        key={t.id}
                        t={t}
                        index={i}
                        selectedCardId={selectedCardId}
                        setSelectedCardId={setSelectedCardId}
                        updateLocalTarjeta={onUpdateLocalTarjeta}
                        deleteTarjeta={onDeleteCard}
                        onRefineCardWithIA={onRefineCardWithIA}
                        previewModes={previewModes}
                        setPreviewModes={setPreviewModes}
                        activeEditorRef={activeEditorRef}
                        setActiveEditorState={setActiveEditorState}
                        isCollapsed={collapsedCards.has(t.id)}
                        toggleCollapse={toggleCollapse}
                        ref={(el) => {
                          cardRefs.current[t.id] = el;
                        }}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center opacity-20 grayscale">
                <div className="text-9xl mb-8">🏺</div>
                <span className="text-2xl font-black uppercase tracking-[1em]">Alquimia LMS</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {showPdf && (
        <div
          onMouseDown={(e) => onStartResizing('pdf', e)}
          className="w-[6px] h-full cursor-col-resize hover:bg-medical-green-400 bg-slate-200 transition-colors z-[100] active:bg-medical-green-600 shrink-0 relative flex items-center justify-center"
          title="Arrastra para redimensionar"
        >
          <div className="w-[1px] h-10 bg-white/50 rounded-full"></div>
        </div>
      )}

      {showPdf && selectedDoc?.url && (
        <div
          style={{ width: `${pdfWidth}%` }}
          className="border-l border-slate-800 bg-slate-900 h-full flex flex-col relative z-[90] shrink-0"
        >
          <div className="h-14 px-4 border-b border-slate-800 bg-slate-950 flex items-center justify-between shrink-0 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${pdfSyncEnabled ? 'bg-emerald-500/20 text-emerald-400' : 'bg-slate-800 text-slate-400'}`}>
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  <path d="M9 13h6m-6 4h6m-6-8h1" />
                </svg>
              </div>
              <div className="min-w-0">
                <span className={`text-[10px] font-black uppercase tracking-widest block ${pdfSyncEnabled ? 'text-emerald-400' : 'text-slate-400'}`}>
                  {pdfSyncEnabled ? 'PDF Sincronizado (ON)' : 'Visor PDF (Estándar)'}
                </span>
                <span className="text-xs text-slate-200 font-bold truncate block max-w-[180px]">
                  Tarjeta {activeIndex + 1}: {activeAdminCard?.titulo || 'Documento'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => togglePdfSync()}
                className={`px-2.5 py-1 rounded-xl text-[10px] font-bold border transition-all flex items-center gap-1.5 ${
                  pdfSyncEnabled
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700 hover:text-slate-200'
                }`}
                title={pdfSyncEnabled ? 'Desactivar sincronización de resaltado' : 'Activar sincronización de resaltado'}
              >
                <div className={`w-2 h-2 rounded-full ${pdfSyncEnabled ? 'bg-emerald-400 shadow-[0_0_6px_#10b981]' : 'bg-slate-500'}`} />
                <span>{pdfSyncEnabled ? 'Sincronizado: ON' : 'Sincronizado: OFF'}</span>
              </button>
              <a
                href={resolvePdfViewerUrl(selectedDoc.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold transition-colors"
                title="Abrir en pestaña nueva"
              >
                ↗
              </a>
            </div>
          </div>
          <div className={`flex-1 bg-slate-900 overflow-hidden relative ${resizingMode ? 'pointer-events-none' : ''}`}>
            <PdfCanvasViewer
              pdfUrl={selectedDoc.url}
              cardTitle={activeAdminCard?.titulo || ''}
              cardContent={activeAdminCard?.contenido || ''}
              cardIndex={activeIndex}
              enableHighlight={pdfSyncEnabled}
              onToggleHighlight={togglePdfSync}
              className="w-full h-full"
            />
          </div>
        </div>
      )}
    </>
  );
}

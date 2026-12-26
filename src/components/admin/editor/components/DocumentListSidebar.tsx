'use client';

import React from 'react';
import { DndContext, type SensorDescriptor, type SensorOptions } from '@dnd-kit/core';
import { arrayMove, SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { DocItem } from '../DocItem';
import { SortableIndexItem } from '../SortableIndexItem';
import type { AdminCard, AdminDocument, NavLevel } from '../types';

interface DocumentListSidebarProps {
  sidebarOpen: boolean;
  navWidth: number;
  isDemoTeacher: boolean;
  isUploading: boolean;
  fileInputRef: React.MutableRefObject<HTMLInputElement | null>;
  navLevel: NavLevel;
  setNavLevel: (level: NavLevel) => void;
  groupedDocs: [string, AdminDocument[]][];
  selectedFolder: string | null;
  setSelectedFolder: (folder: string | null) => void;
  selectedDoc: AdminDocument | null;
  tarjetas: AdminCard[];
  setTarjetas: React.Dispatch<React.SetStateAction<AdminCard[]>>;
  selectedCardId: string | null;
  selectedBulkIds: Set<string>;
  sensors: SensorDescriptor<SensorOptions>[];
  onCreateAsignatura: () => void;
  onTriggerUpload: (folderName?: string | null) => void;
  onFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onDeleteAsignatura: (folder: string) => void;
  onSelectDoc: (doc: AdminDocument) => void;
  onRenameDoc: (id: string, newName: string) => void;
  onDeleteDoc: (id: string) => void;
  onToggleSelectAll: () => void;
  onVerifyBulk: () => void;
  onDeleteBulk: () => void;
  onToggleCardSelection: (id: string) => void;
  onDeleteCard: (id: string) => void;
  onSelectCard: (id: string) => void;
  onPersistCardOrder: (newTs: AdminCard[]) => Promise<void>;
}

export function DocumentListSidebar({
  sidebarOpen,
  navWidth,
  isDemoTeacher,
  isUploading,
  fileInputRef,
  navLevel,
  setNavLevel,
  groupedDocs,
  selectedFolder,
  setSelectedFolder,
  selectedDoc,
  tarjetas,
  setTarjetas,
  selectedCardId,
  selectedBulkIds,
  sensors,
  onCreateAsignatura,
  onTriggerUpload,
  onFileUpload,
  onDeleteAsignatura,
  onSelectDoc,
  onRenameDoc,
  onDeleteDoc,
  onToggleSelectAll,
  onVerifyBulk,
  onDeleteBulk,
  onToggleCardSelection,
  onDeleteCard,
  onSelectCard,
  onPersistCardOrder,
}: DocumentListSidebarProps) {
  return (
    <div
      style={{ width: sidebarOpen ? `${navWidth}px` : '0px' }}
      className={`h-full bg-white border-r border-slate-100 flex flex-col shrink-0 transition-[width] duration-500 z-50 ${
        sidebarOpen ? '' : 'overflow-hidden'
      }`}
    >
      <div className="p-10 border-b border-slate-50 shrink-0 flex items-center justify-between gap-2">
        <div className="flex items-center gap-6">
          <div className="w-14 h-14 rounded-[2rem] bg-slate-50 border-2 border-slate-100 flex items-center justify-center text-4xl shadow-sm">
            🏺
          </div>
          <div>
            <h2 className="text-[14px] font-black uppercase tracking-[0.4em]">Alquimia</h2>
            <p className="text-[10px] font-black text-medical-green-600 uppercase tracking-widest mt-1">
              Admin Panel
            </p>
          </div>
        </div>
        {!isDemoTeacher && (
          <div className="flex items-center gap-2">
            <button
              onClick={onCreateAsignatura}
              className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center text-slate-400 border border-slate-100 hover:bg-slate-900 hover:text-white transition-all shadow-sm shrink-0"
              title="Crear nueva asignatura"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M9 13h6m-3-3v6m-9 1V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
              </svg>
            </button>
            <button
              onClick={() => onTriggerUpload(null)}
              disabled={isUploading}
              className="w-10 h-10 rounded-xl bg-medical-green-50 flex items-center justify-center text-medical-green-600 border border-medical-green-100 hover:bg-medical-green-500 hover:text-white transition-all shadow-sm shrink-0"
              title="Subir nuevo PDF"
            >
              {isUploading ? (
                <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              )}
            </button>
          </div>
        )}
        <input type="file" ref={fileInputRef} onChange={onFileUpload} accept=".pdf" className="hidden" />
      </div>

      <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4">
        {navLevel === 'asignaturas' && (
          <div className="space-y-3 animate-in fade-in duration-300">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <span className="text-[10px] font-black uppercase text-slate-400 tracking-[0.2em]">
                Asignaturas ({groupedDocs.length})
              </span>
              <button
                onClick={onCreateAsignatura}
                className="text-[9px] font-black uppercase text-medical-green-700 bg-medical-green-50 hover:bg-medical-green-100 border border-medical-green-200 px-2.5 py-1 rounded-lg transition-all"
                title="Crear nueva asignatura"
              >
                + Nueva
              </button>
            </div>
            {groupedDocs.map(([folder, docs]) => (
              <div
                key={folder}
                className="group/folder flex items-center justify-between p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm hover:border-medical-green-500 hover:shadow-md transition-all cursor-pointer"
                onClick={() => {
                  setSelectedFolder(folder);
                  setNavLevel('unidades');
                }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-medical-green-50 text-medical-green-600 border border-medical-green-100 flex items-center justify-center font-black shrink-0">
                    📚
                  </div>
                  <div className="flex flex-col min-w-0">
                    <span className="text-[11px] font-black uppercase tracking-wider text-slate-800 truncate">
                      {folder}
                    </span>
                    <span className="text-[9px] font-bold text-slate-400 mt-0.5">
                      {docs.length} Unidades
                    </span>
                  </div>
                </div>
                {!isDemoTeacher && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onTriggerUpload(folder);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-medical-green-600 hover:bg-medical-green-50 transition-all opacity-0 group-hover/folder:opacity-100"
                      title="Subir PDF a esta asignatura"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                        <path d="M12 4v16m8-8H4" />
                      </svg>
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteAsignatura(folder);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition-all opacity-0 group-hover/folder:opacity-100"
                      title="Eliminar asignatura"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                        <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                    <svg className="h-4 w-4 text-slate-300 group-hover/folder:text-medical-green-500 transition-colors ml-1" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                      <path d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {navLevel === 'unidades' && selectedFolder && (
          <div className="space-y-3 animate-in fade-in duration-300">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <button
                onClick={() => setNavLevel('asignaturas')}
                className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-medical-green-700 hover:text-medical-green-900 transition-colors bg-medical-green-50 border border-medical-green-100 px-3 py-1.5 rounded-xl shadow-sm"
              >
                <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                  <path d="M15 19l-7-7 7-7" />
                </svg>
                Asignaturas
              </button>
              <button
                onClick={() => onTriggerUpload(selectedFolder)}
                className="p-1.5 px-3 rounded-xl bg-medical-green-500 text-white hover:bg-medical-green-600 shadow-sm transition-all text-[9px] font-black uppercase tracking-wider flex items-center gap-1"
              >
                + Subir PDF
              </button>
            </div>

            <div className="px-1 py-1">
              <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">
                {selectedFolder}
              </span>
              <span className="text-[9px] font-bold text-slate-400 block mb-2">
                {((groupedDocs.find(([f]) => f === selectedFolder) || [])[1] || []).length} Unidades
              </span>
            </div>

            <div className="space-y-2">
              {((groupedDocs.find(([f]) => f === selectedFolder) || [])[1] || []).map((doc) => (
                <DocItem
                  key={doc.id}
                  doc={doc}
                  isSelected={selectedDoc?.id === doc.id}
                  onSelect={(d) => onSelectDoc(d)}
                  onRename={onRenameDoc}
                  onDelete={onDeleteDoc}
                />
              ))}
            </div>
          </div>
        )}

        {navLevel === 'temas' && selectedDoc && (
          <div className="space-y-3 animate-in fade-in duration-300">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <button
                onClick={() => setNavLevel('unidades')}
                className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-medical-green-700 hover:text-medical-green-900 transition-colors bg-medical-green-50 border border-medical-green-100 px-3 py-1.5 rounded-xl shadow-sm"
              >
                <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                  <path d="M15 19l-7-7 7-7" />
                </svg>
                Unidades
              </button>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                <button
                  onClick={onToggleSelectAll}
                  className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-slate-100 text-slate-600 hover:bg-slate-200"
                >
                  {selectedBulkIds.size === tarjetas.length ? 'Ninguno' : 'Todos'}
                </button>
                {(selectedBulkIds.size > 0 || tarjetas.some((t) => t.needs_review)) && (
                  <button
                    onClick={onVerifyBulk}
                    className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white transition-all"
                    title={
                      selectedBulkIds.size > 0
                        ? 'Verificar tarjetas seleccionadas'
                        : 'Verificar todas las tarjetas pendientes'
                    }
                  >
                    {selectedBulkIds.size > 0 ? `Verificar (${selectedBulkIds.size})` : 'Verificar todo'}
                  </button>
                )}
                {selectedBulkIds.size > 0 && (
                  <button
                    onClick={onDeleteBulk}
                    className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-red-50 text-red-600 hover:bg-red-600 hover:text-white"
                  >
                    Borrar ({selectedBulkIds.size})
                  </button>
                )}
              </div>
            </div>

            <div className="px-1">
              <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1 truncate">
                {selectedDoc.nombre}
              </span>
              <span className="text-[9px] font-bold text-slate-400 block mb-2">
                {tarjetas.length} Temas
              </span>
            </div>

            <DndContext
              sensors={sensors}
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
                <div className="space-y-2 max-h-[calc(100vh-240px)] overflow-y-auto custom-scrollbar pr-1">
                  {tarjetas.map((t, i) => (
                    <SortableIndexItem
                      key={t.id}
                      id={t.id}
                      index={i}
                      titulo={t.titulo}
                      needsReview={Boolean(t.needs_review)}
                      isActive={selectedCardId === t.id}
                      isSelected={selectedBulkIds.has(t.id)}
                      onToggleSelect={onToggleCardSelection}
                      onDelete={onDeleteCard}
                      onSelect={() => onSelectCard(t.id)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}
      </div>
    </div>
  );
}

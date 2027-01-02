'use client';

import React from 'react';
import { ListOrdered } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import type { AdminCard, SaveStatus } from '../types';

interface DocumentEditorToolbarProps {
  saveStatus: SaveStatus;
  isFullAdmin: boolean;
  activeView: 'editor' | 'requests';
  onChangeView: (view: 'editor' | 'requests') => void;
  toolsMenuOpen: boolean;
  setToolsMenuOpen: (open: boolean) => void;
  activeEditorRef: React.MutableRefObject<Editor | null>;
  activeEditorState: Editor | null;
  tarjetas: AdminCard[];
  setTarjetas: React.Dispatch<React.SetStateAction<AdminCard[]>>;
  onAddCard: () => void;
  onAutoStructure: () => void;
  onManualSave: () => void;
  onOpenDatasets: () => void;
  onLogout: () => void;
}

export function DocumentEditorToolbar({
  saveStatus,
  isFullAdmin,
  activeView,
  onChangeView,
  toolsMenuOpen,
  setToolsMenuOpen,
  activeEditorRef,
  activeEditorState,
  tarjetas,
  setTarjetas,
  onAddCard,
  onAutoStructure,
  onManualSave,
  onOpenDatasets,
  onLogout,
}: DocumentEditorToolbarProps) {
  return (
    <>
      <header className="h-16 border-b border-slate-100 bg-white flex items-center px-8 justify-between shrink-0 z-[110] shadow-xs sticky top-0">
        <div className="flex items-center gap-6">
          <a href="/dashboard" className="flex items-center gap-4 group/back">
            <div className="w-10 h-10 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-center text-2xl shadow-sm group-hover/back:scale-110 transition-all">
              🏺
            </div>
            <div className="flex flex-col">
              <h1 className="font-extrabold text-base tracking-tight text-slate-800 leading-none">
                Admin <span className="text-medical-green-500 italic">Editor</span>
              </h1>
              <div className="flex items-center gap-2 mt-1">
                <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-widest">
                  En línea
                </span>
              </div>
            </div>
          </a>
        </div>
        {isFullAdmin ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangeView('editor')}
              className={`px-3.5 py-2 rounded-xl font-black text-xs transition-all border ${
                activeView === 'editor'
                  ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Editor
            </button>
            <button
              type="button"
              onClick={() => onChangeView('requests')}
              className={`px-3.5 py-2 rounded-xl font-black text-xs transition-all border ${
                activeView === 'requests'
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
              }`}
            >
              Solicitudes de acceso
            </button>
            <button
              type="button"
              onClick={onOpenDatasets}
              className="px-3.5 py-2 rounded-xl bg-slate-900 text-white font-black text-xs hover:bg-medical-green-600 transition-all shadow-sm flex items-center gap-2"
            >
              <span>🤖</span>
              <span>Datasets ML &amp; Cerebro</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled
            aria-disabled="true"
            title="Exclusivo de administradores"
            className="px-4 py-2 rounded-xl bg-slate-200 text-slate-400 font-black text-xs cursor-not-allowed select-none flex items-center gap-2 border border-slate-200"
          >
            <span>🔒</span>
            <span>Datasets ML &amp; Cerebro</span>
          </button>
        )}

        <div className="flex items-center gap-3">
          <button
            onClick={onAddCard}
            className="flex items-center gap-2 bg-slate-900 text-white px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-800 transition-all active:scale-95 shadow-md"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
              <path d="M12 4v16m8-8H4" />
            </svg>
            NUEVA
          </button>

          <div className="relative">
            <button
              onClick={() => setToolsMenuOpen(!toolsMenuOpen)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest border-2 transition-all ${
                toolsMenuOpen
                  ? 'bg-medical-green-500 text-white border-medical-green-500'
                  : 'bg-white text-medical-green-600 border-medical-green-100 hover:border-medical-green-500'
              }`}
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              IA
            </button>
            {toolsMenuOpen && (
              <>
                <div className="fixed inset-0 z-[110]" onClick={() => setToolsMenuOpen(false)}></div>
                <div className="absolute right-0 mt-3 w-72 bg-white/90 backdrop-blur-xl border border-slate-100 rounded-[2rem] shadow-2xl z-[120] p-4 overflow-hidden animate-in fade-in zoom-in duration-200">
                  <div className="p-4 mb-2 border-b border-slate-50 flex items-center gap-3 text-medical-green-600">
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                      <path d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9l-.707.707M12 18a6 6 0 100-12 6 6 0 000 12z" />
                    </svg>
                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                      Inteligencia Artificial
                    </span>
                  </div>
                  <button
                    onClick={onAutoStructure}
                    className="w-full text-left p-4 rounded-2xl hover:bg-medical-green-50 flex items-center gap-4 transition-all group/tool"
                  >
                    <div className="w-10 h-10 rounded-xl bg-slate-50 group-hover/tool:bg-white flex items-center justify-center text-xl shadow-sm transition-all">
                      🪄
                    </div>
                    <div className="flex-1">
                      <div className="text-[11px] font-black uppercase text-slate-800 tracking-tight">
                        Auto-Estructurar
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5 whitespace-nowrap">
                        Analizar y crear temas
                      </div>
                    </div>
                  </button>
                  <button
                    onClick={() => {
                      const cleaned = tarjetas.map((t) => ({
                        ...t,
                        contenido: t.contenido.replace(/\*\*\s*(.+?)\s*\*\*/gs, '**$1**'),
                      }));
                      setTarjetas(cleaned);
                      onManualSave();
                      setToolsMenuOpen(false);
                    }}
                    className="w-full text-left p-4 rounded-2xl hover:bg-slate-50 flex items-center gap-4 transition-all group/tool"
                  >
                    <div className="w-10 h-10 rounded-xl bg-slate-50 group-hover/tool:bg-white flex items-center justify-center text-xl shadow-sm transition-all">
                      ✨
                    </div>
                    <div className="flex-1">
                      <div className="text-[11px] font-black uppercase text-slate-800 tracking-tight">
                        Limpiar
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5 whitespace-nowrap">
                        Compactar negritas
                      </div>
                    </div>
                  </button>
                </div>
              </>
            )}
          </div>

          <a
            href="/admin/alumnos"
            className="bg-white text-slate-800 px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-50 shadow-sm active:scale-95 transition-all flex items-center gap-2 border border-slate-200 shrink-0"
            title="Ver progreso de alumnos"
          >
            <span>Alumnos</span>
          </a>
          <a
            href="/admin/calendario"
            className="bg-slate-900 text-white px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-800 shadow-md active:scale-95 transition-all flex items-center gap-2 border border-slate-700 shrink-0"
            title="Ir al Calendario Admin"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-medical-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <span>Calendario</span>
          </a>
          <button
            onClick={onManualSave}
            className="bg-medical-green-600 text-white px-5 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-medical-green-700 shadow-md active:scale-95 transition-all"
          >
            GUARDAR
          </button>

          <button
            onClick={onLogout}
            className="bg-slate-100 text-slate-400 hover:text-red-600 hover:bg-red-50 p-2.5 rounded-2xl transition-all shadow-sm group/logout"
            title="Cerrar Sesión Segura"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 group-hover/logout:scale-110 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
              <path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
          </button>

          <div className="flex flex-col items-center justify-center border-l border-slate-100 pl-3">
            <span
              title={
                saveStatus === 'unsaved'
                  ? 'Cambios pendientes de guardar'
                  : saveStatus === 'saving'
                    ? 'Guardando...'
                    : saveStatus === 'saved'
                      ? 'Guardado'
                      : saveStatus === 'error'
                        ? 'Error al guardar'
                        : 'Sincronizado'
              }
              className={`w-2.5 h-2.5 rounded-full ${
                saveStatus === 'saving'
                  ? 'bg-orange-500 animate-pulse'
                  : saveStatus === 'unsaved'
                    ? 'bg-amber-400 ring-2 ring-amber-200'
                    : saveStatus === 'saved'
                      ? 'bg-medical-green-500'
                      : saveStatus === 'error'
                        ? 'bg-rose-500'
                        : 'bg-slate-200 shadow-inner'
              }`}
            />
            <span className="text-[7px] font-bold uppercase text-slate-400 tracking-[0.2em] mt-0.5">
              {saveStatus === 'unsaved' ? 'Pendiente' : 'Sync'}
            </span>
          </div>
        </div>
      </header>

      {activeView === 'editor' && (
        <div className="h-13 border-b border-slate-200/80 bg-slate-50/90 backdrop-blur-md flex items-center px-6 justify-center shrink-0 z-[105] shadow-xs">
        <div className="flex items-center gap-1 bg-white/90 p-1 rounded-2xl border border-slate-200/80 shadow-sm overflow-x-auto custom-scrollbar max-w-full">
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBold().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('bold') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-bold'}`} title="Negrita (B)">B</button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleItalic().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('italic') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 italic font-serif text-base'}`} title="Cursiva (I)">I</button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleUnderline().run(); }} className={`w-8 h-8 rounded-xl transition-all underline underline-offset-2 ${activeEditorState?.isActive('underline') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-semibold'}`} title="Subrayado (Ctrl+U)">U</button>
          {([2, 3, 4, 5, 6] as const).map((level) => (
            <button
              key={level}
              onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleHeading({ level }).run(); }}
              className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('heading', { level }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-black text-[11px]'}`}
              title={`Encabezado H${level}`}
            >
              H{level}
            </button>
          ))}
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleHighlight().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('highlight') ? 'bg-yellow-400 text-slate-900 shadow-md font-bold' : 'hover:bg-slate-100 text-slate-600'}`} title="Resaltado amarillo">✨</button>

          <div className="w-px h-4 bg-slate-200 mx-1"></div>

          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBulletList().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('bulletList') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Lista de Viñetas">
            <svg className="h-4 w-4 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
              <circle cx="4.5" cy="6" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="4.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="4.5" cy="18" r="1.5" fill="currentColor" stroke="none" />
              <path strokeLinecap="round" d="M9 6h11M9 12h11M9 18h11" />
            </svg>
          </button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleOrderedList().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('orderedList') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Lista Numerada">
            <ListOrdered className="h-4 w-4 mx-auto" strokeWidth={2.25} />
          </button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBlockquote().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('blockquote') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-serif text-lg font-bold'}`} title="Cita en Bloque">”</button>

          <div className="w-px h-4 bg-slate-200 mx-1"></div>

          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('left').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'left' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Alinear a la Izquierda"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M4 12h10M4 18h16" /></svg></button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('center').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'center' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Alinear al Centro"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M7 12h10M4 18h16" /></svg></button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('justify').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'justify' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Texto Justificado"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg></button>

          <div className="w-px h-4 bg-slate-200 mx-1"></div>

          <div className="relative flex items-center gap-1">
            <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().insertTable({ rows: 2, cols: 3 }).run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('table') ? 'bg-medical-green-500 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Insertar Tabla">
              <svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 10h18M3 14h18m-9-4v8" /></svg>
            </button>
            {activeEditorState?.isActive('table') && (
              <div className="flex items-center gap-1 animate-in fade-in slide-in-from-left-2 duration-300 ml-1 border-l border-slate-200 pl-1.5">
                <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().addRowAfter().run(); }} className="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-medical-green-600 transition-all flex items-center justify-center" title="Añadir Fila"><svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 12h18M12 3v18" /></svg></button>
                <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().addColumnAfter().run(); }} className="w-7 h-7 rotate-90 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-medical-green-600 transition-all flex items-center justify-center" title="Añadir Columna"><svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 12h18M12 3v18" /></svg></button>
                <div className="w-px h-3.5 bg-slate-200 mx-0.5"></div>
                <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().deleteRow().run(); }} className="w-7 h-7 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-500 transition-all flex items-center justify-center" title="Borrar Fila"><svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M6 18L18 6M6 6l12 12" /></svg></button>
                <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().deleteTable().run(); }} className="w-7 h-7 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-500 transition-all flex items-center justify-center" title="Eliminar Tabla"><svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg></button>
              </div>
            )}
          </div>

          <div className="w-px h-4 bg-slate-200 mx-1"></div>

          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().unsetAllMarks().clearNodes().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all" title="Limpiar todo el formato">🧹</button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().undo().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all font-bold text-xs" title="Deshacer (Ctrl+Z)">↩️</button>
          <button onMouseDown={(e) => { e.preventDefault(); activeEditorRef.current?.chain().focus().redo().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all font-bold text-xs" title="Rehacer (Ctrl+Y)">↪️</button>
        </div>
        </div>
      )}
    </>
  );
}

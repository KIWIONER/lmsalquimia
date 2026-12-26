'use client';
import { ListOrdered } from 'lucide-react';
import DatasetViewerModal from './DatasetViewerModal';

function extractAIText(data: any): string {
    if (!data) return "";
    if (typeof data === "string") return data;
    if (Array.isArray(data)) {
        if (data.length === 0) return "";
        for (const item of data) {
            const res = extractAIText(item);
            if (res) return res;
        }
    }
    if (typeof data === "object") {
        return (
            extractAIText(data.output) ||
            extractAIText(data.text) ||
            extractAIText(data.content) ||
            extractAIText(data.response) ||
            extractAIText(data.message) ||
            extractAIText(data.reply) ||
            extractAIText(data.json) ||
            extractAIText(data.data) ||
            ""
        );
    }
    return "";
}
import { normalizeCardContent } from '@/lib/domain/codeFormatter';
import { extractCardSearchAnchor, buildPdfViewerUrl } from '@/lib/domain/pdfSync';
import { PdfCanvasViewer, resolvePdfViewerUrl } from '@/components/pdf/PdfCanvasViewer';
import React, { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '@/lib/shared/supabase';
import RichCardEditor from './RichCardEditor';
import { toKebabCase, splitIntoBlocks, joinBlocks, isIndexTitle } from '@/lib/domain/content';
import ReactMarkdown from 'react-markdown';
import { defaultRemarkPlugins, defaultRehypePlugins } from '@/lib/domain/markdownPlugins';
import AdminProtectedRoute from './AdminProtectedRoute';

// Dnd Kit Imports
import {
  DndContext, 
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';

// --- SUB-COMPONENTES AUXILIARES (DEFINIDOS FUERA PARA EVITAR RE-RENDER) ---

const DocItem: React.FC<any> = ({ doc, isSelected, onSelect, onRename, onDelete }) => {
    const [isEditing, setIsEditing] = useState(false);
    const [tempName, setTempName] = useState(doc.nombre);
    const cardCount = doc.tarjetas?.length || 0;
    
    const handleSave = () => { onRename(doc.id, tempName); setIsEditing(false); };
    
    return (
        <div className="mb-1.5 flex items-center group/doc mr-2">
            <div className={`flex-1 flex items-center gap-3 py-2.5 px-4 rounded-xl border transition-all ${isSelected ? 'bg-white border-medical-green-500 shadow-md ring-2 ring-medical-green-50' : 'border-transparent text-slate-400 hover:bg-white hover:border-slate-100 hover:shadow-sm'}`}>
                {/* INDICADOR DE ESTADO (PUNTO) */}
                <div className={`w-2 h-2 rounded-full shrink-0 ${cardCount > 0 ? 'bg-medical-green-500 shadow-[0_0_8px_rgba(34,197,94,0.4)]' : 'bg-slate-200 shadow-inner'}`} />
                
                {isEditing ? (
                    <input autoFocus value={tempName} onChange={e => setTempName(e.target.value)} onBlur={handleSave} onKeyDown={e => e.key === 'Enter' && handleSave()} className="bg-transparent border-none text-slate-900 font-bold text-[11px] uppercase tracking-wider focus:outline-none w-full" />
                ) : (
                    <div className="flex-1 flex items-center justify-between gap-2 overflow-hidden">
                        <div className="flex flex-col min-w-0" onClick={() => onSelect(doc)}>
                            <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-black text-[11px] uppercase tracking-wider cursor-pointer text-left break-words leading-tight text-slate-700 truncate">{doc.nombre}</span>
                                {doc.estado === 'borrador' && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[7px] font-black uppercase tracking-wider shrink-0">Borrador</span>
                                )}
                            </div>
                            <span className={`text-[8px] font-bold uppercase tracking-widest mt-0.5 ${cardCount > 0 ? 'text-medical-green-600' : 'text-slate-300'}`}>
                                {cardCount > 0 ? `${cardCount} temas listos` : 'Vacío (IA)'}
                            </span>
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover/doc:opacity-100 transition-all shrink-0">
                            <button onClick={(e) => { e.stopPropagation(); setIsEditing(true); }} className="p-1 hover:text-medical-green-600 transition-all" title="Renombrar Unidad">
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                            </button>
                            <button onClick={(e) => { e.stopPropagation(); onDelete(doc.id); }} className="p-1 hover:text-red-500 transition-all" title="Eliminar Unidad">
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

const SortableIndexItem: React.FC<any> = ({ id, index, titulo, needsReview, onSelect, isActive, isSelected, onToggleSelect, onDelete }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
    const style: React.CSSProperties = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1, position: 'relative', zIndex: 10 };
    
    return (
        <div ref={setNodeRef} style={style} className="mb-2 relative group/item">
            {/* CHECKBOX SELECTION */}
            <div className="absolute -left-9 top-1/2 -translate-y-1/2 flex items-center gap-2">
                <button 
                    onClick={(e) => { e.stopPropagation(); onToggleSelect(id); }}
                    className={`w-5 h-5 rounded-md border-2 transition-all flex items-center justify-center ${isSelected ? 'bg-medical-green-500 border-medical-green-500 text-white shadow-sm' : 'bg-white border-slate-200 hover:border-slate-400'}`}
                >
                    {isSelected && <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="4"><path d="M5 13l4 4L19 7" /></svg>}
                </button>
            </div>

            <div
                role="button"
                tabIndex={0}
                onClick={onSelect}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
                className={`w-full text-left py-2.5 px-4 rounded-xl flex items-start gap-3 transition-all border-2 cursor-pointer ${
                    isActive
                        ? 'bg-medical-green-500 text-white border-medical-green-500 shadow-lg'
                        : needsReview
                            ? 'bg-orange-50/40 border-orange-200/80 text-slate-700 hover:border-orange-300 hover:shadow-sm'
                            : 'bg-white border-slate-50 text-slate-500 hover:border-slate-200 hover:shadow-sm'
                }`}
            >
                <span className={`flex-shrink-0 text-[10px] font-black w-6 h-6 rounded-lg flex items-center justify-center border mt-0.5 ${isActive ? 'bg-medical-green-600 border-medical-green-400' : 'bg-slate-50 border-slate-100'}`}>{index + 1}</span>
                <span
                    className={`w-2.5 h-2.5 rounded-full flex-shrink-0 mt-1.5 ${
                        needsReview
                            ? 'bg-orange-500 ring-2 ring-white shadow-sm'
                            : isActive
                                ? 'bg-emerald-200 ring-2 ring-white/80'
                                : 'bg-emerald-500'
                    }`}
                    title={needsReview ? 'Pendiente de revisión docente' : 'Verificada'}
                />
                <span className="text-[13px] font-bold leading-tight whitespace-normal break-words flex-1 tracking-tight">{titulo || 'Sin título'}</span>
                <div className="flex items-center gap-1 flex-shrink-0">
                    {/* QUICK DELETE (ROJO) */}
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); if (confirm('¿Borrar esta tarjeta?')) onDelete(id); }}
                        className={`opacity-0 group-hover/item:opacity-100 p-1 rounded-lg transition-all ${isActive ? 'text-white/80 hover:text-white hover:bg-white/15' : 'text-red-400 hover:text-red-600 hover:bg-red-50'}`}
                        title="Eliminar tarjeta"
                    >
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    </button>
                    <div {...attributes} {...listeners} className={`p-1 cursor-grab active:cursor-grabbing transition-colors ${isActive ? 'text-medical-green-200 hover:text-white' : 'text-slate-300 hover:text-slate-500'}`}>
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 8h16M4 16h16" /></svg>
                    </div>
                </div>
            </div>
        </div>
    );
};

const SortableCard = React.forwardRef<HTMLDivElement, any>(({ t, index, selectedCardId, setSelectedCardId, updateLocalTarjeta, deleteTarjeta, onSplitIA, previewModes, setPreviewModes, activeEditorRef, setActiveEditorState, isCollapsed, toggleCollapse }, ref) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: t.id });
    const style: React.CSSProperties = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1, position: 'relative', zIndex: 1 };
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
        <div ref={setNodeRef} style={style} className="group/card relative scroll-mt-6" id={`card-item-${t.id}`}>
            {/* ANCLA PARA SCROLL */}
            <div ref={ref} className="absolute -top-32" id={`card-${t.id}`} />
            
            <div className={`bg-white rounded-[3rem] border-2 transition-all p-12 ${selectedCardId === t.id ? 'border-medical-green-500 shadow-2xl scale-[1.02]' : 'border-slate-50 shadow-sm opacity-90'}`} onClick={() => setSelectedCardId(t.id)}>
                <div className="mb-8 pb-8 border-b border-slate-50">
                    <div className="flex items-center justify-between mb-6 gap-2 flex-wrap">
                        <div className="flex items-center gap-2.5">
                            <div {...attributes} {...listeners} className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black cursor-grab active:cursor-grabbing hover:bg-medical-green-600 transition-colors shrink-0">{index + 1}</div>
                            {t.needs_review ? (
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); updateLocalTarjeta(t.id, { needs_review: false }); }}
                                    className="px-2.5 py-1 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 text-[9px] font-black uppercase tracking-wider transition-all shadow-2xs"
                                    title="Haz clic cuando hayas revisado esta tarjeta contra el PDF"
                                >
                                    Pendiente · Verificar ✓
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); updateLocalTarjeta(t.id, { needs_review: true }); }}
                                    className="px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[9px] font-bold uppercase tracking-wider transition-all"
                                    title="Tarjeta verificada (clic para volver a marcar como pendiente)"
                                >
                                    Verificada ✓
                                </button>
                            )}
                        </div>
                        
                        <div className="flex items-center gap-3">
                            <button onClick={(e) => { e.stopPropagation(); onSplitIA(t.id); }} className="p-2 rounded-xl border border-slate-100 bg-slate-50 text-medical-green-600 hover:bg-medical-green-500 hover:text-white transition-all shadow-sm" title="Perfeccionar con IA">
                                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                            </button>
                            <button onClick={(e) => { e.stopPropagation(); toggleCollapse(t.id); }} className={`p-2 rounded-xl border transition-all ${isCollapsed ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-50 text-slate-400 border-slate-100 hover:border-slate-300'}`}>
                                <svg className={`h-5 w-5 transition-transform ${isCollapsed ? '' : 'rotate-180'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M19 9l-7 7-7-7" /></svg>
                            </button>
                            <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/70">
                                {(['editor', 'markdown', 'preview'] as const).map((mode) => {
                                    const currentMode = previewModes[t.id] === true ? 'preview' : (previewModes[t.id] || 'editor');
                                    const isActiveMode = currentMode === mode;
                                    const label = mode === 'editor' ? 'Editor' : mode === 'markdown' ? 'Markdown' : 'Preview';
                                    return (
                                        <button
                                            key={mode}
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); setPreviewModes((p: any) => ({ ...p, [t.id]: mode })); }}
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
                            <button onClick={(e) => { e.stopPropagation(); deleteTarjeta(t.id); }} className="p-2 text-slate-300 hover:text-red-500 transition-colors">
                                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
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
                        {(previewModes[t.id] === true || previewModes[t.id] === 'preview') ? (
                            <div className="prose prose-slate max-w-none card-preview"><ReactMarkdown remarkPlugins={defaultRemarkPlugins} rehypePlugins={defaultRehypePlugins}>{t.contenido}</ReactMarkdown></div>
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
});

// --- COMPONENTE PRINCIPAL ---

const DocumentEditor = () => {
    const [documents, setDocuments] = useState<any[]>([]);
    const [selectedDoc, setSelectedDoc] = useState<any>(null);
    const [tarjetas, setTarjetas] = useState<any[]>([]);
    const [sidebarOpen, setSidebarOpen] = useState(true);
    const [expandedFolders, setExpandedFolders] = useState<Set<any>>(new Set());
    const [selectedCardId, setSelectedCardId] = useState<any>(null);
    const handleSelectCard = useCallback((cardId: string) => {
        setSelectedCardId(cardId);
        setTimeout(() => {
            const el = document.getElementById(`card-item-${cardId}`) || document.getElementById(`card-${cardId}`) || cardRefs.current[cardId];
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 50);
    }, []);

    const [previewModes, setPreviewModes] = useState<Record<string, any>>({});
    const [activeEditorState, setActiveEditorState] = useState<any>(null);
    const [saveStatus, setSaveStatus] = useState('idle');
    const [isProcessing, setIsProcessing] = useState(false);
    const [isPublishing, setIsPublishing] = useState(false);
    const [activeJob, setActiveJob] = useState<{ jobId: string; status: string; label: string } | null>(null);
    const [selectedBulkIds, setSelectedBulkIds] = useState<Set<any>>(new Set());
    const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
    const [collapsedCards, setCollapsedCards] = useState<Set<any>>(new Set());
    const [showPdf, setShowPdf] = useState(false);
    const [pdfSyncEnabled, setPdfSyncEnabled] = useState<boolean>(() => {
        if (typeof window !== "undefined") {
            const saved = localStorage.getItem("alquimia_pdf_sync_enabled");
            return saved === "true"; // Default is OFF
        }
        return false;
    });
    const [isDatasetModalOpen, setIsDatasetModalOpen] = useState(false);
    const togglePdfSync = useCallback((val?: boolean) => {
        setPdfSyncEnabled(prev => {
            const next = typeof val === "boolean" ? val : !prev;
            if (typeof window !== "undefined") {
                localStorage.setItem("alquimia_pdf_sync_enabled", String(next));
            }
            return next;
        });
    }, []);
    const [pdfWidth, setPdfWidth] = useState(45);
    const [navWidth, setNavWidth] = useState(400);
    const [resizingMode, setResizingMode] = useState<any>(null); // 'nav' | 'pdf' | null
    const [navLevel, setNavLevel] = useState<'asignaturas' | 'unidades' | 'temas'>('asignaturas');
    const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
    const [asignaturasOpen, setAsignaturasOpen] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [promptModal, setPromptModal] = useState<any>({ isOpen: false, title: '', defaultValue: '', onConfirm: null, onCancel: null });
    const [docOrderMaps, setDocOrderMaps] = useState<any>(() => { if (typeof window !== 'undefined') { const saved = localStorage.getItem('alquimia_docs_order'); return saved ? JSON.parse(saved) : {}; } return {}; });
    const [adminRole, setAdminRole] = useState<'admin' | 'demo_teacher'>('admin');
    const isDemoTeacher = adminRole === 'demo_teacher';

    useEffect(() => {
        fetch('/api/admin/auth/me', { headers: { 'Cache-Control': 'no-cache' } })
            .then(r => r.ok ? r.json() : null)
            .then(d => {
                if (d?.user?.role === 'demo_teacher') setAdminRole('demo_teacher');
            })
            .catch(() => {});
    }, []);

    const handleLogout = async () => {
        await fetch('/api/admin/auth/logout', { method: 'POST' }).catch(() => {});
        await supabase.auth.signOut();
        window.location.reload();
    };
    
    const activeEditorRef = useRef<any>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const activeUploadFolderRef = useRef<any>(null);
    const cardsScrollRef = useRef<HTMLDivElement | null>(null);
    const cardRefs = useRef<Record<string, any>>({});
    const editorScrollContainerRef = useRef<HTMLDivElement>(null);
    const scrollTimeoutRef = useRef<any>(null);
    const autosaveTimers = useRef<Record<string, any>>({});

    


    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

    useEffect(() => { fetchDocuments(); }, []);

    // Scroll libre manual por usuario

    const fetchDocuments = async () => {
        try { 
            const res = await fetch('/api/admin/documents');
            const data = await res.json();
            if (data.documents) {
                setDocuments(data.documents);
            }
        } catch (err) { 
            console.error('Error docs:', err); 
        }
    };

    const fetchTarjetas = async (docId: any, docObject?: any) => {
        try { 
            const res = await fetch(`/api/admin/tarjetas?doc_id=${docId}`);
            const data = await res.json();
            if (data.cards && data.cards.length > 0) {
                setTarjetas(data.cards);
                setSelectedCardId(data.cards[0].id);
            } else {
                // Fallback: Si no hay filas en tarjetas pero el doc tiene contenido
                const targetDoc = docObject || documents.find((d: any) => d.id === docId);
                if (targetDoc && targetDoc.contenido) {
                    const parsed = splitIntoBlocks(targetDoc.contenido);
                    const formatted = parsed.map((p: any, idx: number) => ({
                        id: 'temp-' + idx,
                        documento_id: docId,
                        titulo: p.title || `Sección ${idx + 1}`,
                        contenido: p.content,
                        orden: idx
                    }));
                    setTarjetas(formatted);
                    if (formatted.length > 0) setSelectedCardId(formatted[0].id);
                } else {
                    setTarjetas([]);
                }
            }
        } catch (err) { 
            console.error('Error temas:', err); 
            setTarjetas([]);
        }
    };

    const groupedDocs = useMemo(() => {
        const groups: Record<string, any[]> = {};
        documents.forEach((doc: any) => { 
            const f = doc.carpeta || 'General'; 
            if (!groups[f]) groups[f] = []; 
            
            if (!doc.nombre?.toLowerCase().includes('.emptyfolderplaceholder')) {
                groups[f].push(doc); 
            }
        });
        
        Object.keys(groups).forEach(folder => {
            groups[folder].sort((a: any, b: any) => {
                return a.nombre.localeCompare(b.nombre, undefined, { numeric: true, sensitivity: 'base' });
            });
        });
        
        return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
    }, [documents]);

    const handleSelectDoc = (doc: any) => { 
        setTarjetas([]); 
        setSelectedCardId(null); 
        setActiveEditorState(null); 
        activeEditorRef.current = null; 
        setSelectedDoc(doc); 
        if (doc.carpeta) setSelectedFolder(doc.carpeta);
        fetchTarjetas(doc.id, doc); 
        setNavLevel('temas');
    };
    const toggleFolder = (folder: any) => { setExpandedFolders((prev: any) => { const next = new Set(prev); if (next.has(folder)) next.delete(folder); else next.add(folder); return next; }); };
    
    const postAdminApi = async (endpoint: '/api/admin/tarjetas' | '/api/admin/documents', payload: Record<string, any>) => {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Error en ${endpoint}`);
        return data;
    };

    const renameDoc = async (id: any, newName: any) => {
        setDocuments((prev: any[]) => prev.map((d: any) => d.id === id ? { ...d, nombre: newName } : d));
        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/documents', { action: 'rename_document', id, newName });
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Rename doc error:', err);
            setSaveStatus('error');
        }
    };

    const handleDeleteDoc = async (id: any) => {
        if (!confirm('¿Seguro que deseas eliminar permanentemente esta unidad didáctica y todas sus tarjetas? Esta acción no se puede deshacer.')) return;
        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/documents', { action: 'delete_document', id });
            if (selectedDoc?.id === id) { setSelectedDoc(null); setTarjetas([]); }
            await fetchDocuments();
            setSaveStatus('saved');
        } catch (error) {
            console.error(error);
            alert('Error eliminando la unidad didáctica.');
            setSaveStatus('error');
        } finally { setTimeout(() => setSaveStatus('idle'), 2000); }
    };

    const handleDeleteAsignatura = async (folder: any) => {
        if (!confirm(`¿Estás TOTALMENTE SEGURO de querer borrar la asignatura completa "${folder}"? Esto borrará todas las unidades y tarjetas que contiene para siempre. Esta acción ES DEFINITIVA.`)) return;
        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/documents', { action: 'delete_asignatura', folder });
            
            if (selectedDoc && selectedDoc.carpeta === folder) { setSelectedDoc(null); setTarjetas([]); }
            await fetchDocuments();
            setSaveStatus('saved');
        } catch (error) {
            console.error(error);
            alert('Error eliminando la asignatura.');
            setSaveStatus('error');
        } finally { setTimeout(() => setSaveStatus('idle'), 2000); }
    };

    const triggerUpload = (folderName: any = null) => {
        activeUploadFolderRef.current = folderName;
        fileInputRef.current?.click();
    };

    const openPrompt = (title: any, defaultValue: any = '') => {
        return new Promise((resolve) => {
            setPromptModal({
                isOpen: true,
                title,
                defaultValue,
                onConfirm: (val: any) => { setPromptModal({ isOpen: false }); resolve(val); },
                onCancel: () => { setPromptModal({ isOpen: false }); resolve(null); }
            });
        });
    };

    const handleCreateAsignatura = async () => {
        const name = await openPrompt("Nombre de la nueva Asignatura:") as string;
        if (!name) return;
        setSaveStatus('saving');
        try {
            const res = await fetch('/api/admin/documents', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'create_asignatura', name })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error creando asignatura');
            await fetchDocuments();
            setSaveStatus('saved');
        } catch (error) {
            console.error('Error creando asignatura:', error);
            setSaveStatus('error');
        } finally {
            setTimeout(() => setSaveStatus('idle'), 2000);
        }
    };

    const handleFileUpload = async (e: any) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.type !== 'application/pdf') {
            alert('Por favor, selecciona un archivo PDF válido.');
            return;
        }

        const preselectedValue = activeUploadFolderRef.current;
        const asignatura = (preselectedValue || await openPrompt("¿A qué Asignatura pertenece este PDF?", "Nueva Asignatura")) as string;
        if (!asignatura) return; // cancelado por el usuario

        setIsUploading(true);
        setSaveStatus('saving');
        
        try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('asignatura', asignatura.trim());

            const res = await fetch('/api/admin/upload', {
                method: 'POST',
                body: formData
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error al subir el PDF');

            await fetchDocuments();
            if (data.document) {
                setSelectedDoc(data.document);
                setSelectedFolder(data.document.carpeta);
                setNavLevel('temas');
            }

            if (data.s3Key && data.document?.id) {
                void runAsyncPdfStructureJob(data.s3Key, data.document.id, asignatura.trim(), file.name);
            }
            setSaveStatus('saved');
        } catch (error: any) {
            console.error('Error subiendo PDF:', error);
            alert(`Error al subir el PDF: ${error.message || JSON.stringify(error)}`);
            setSaveStatus('error');
        } finally {
            setIsUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
            setTimeout(() => setSaveStatus('idle'), 3000);
        }
    };

    const updateLocalTarjeta = (id: any, fields: any) => {
        setTarjetas((prev: any[]) => prev.map((t: any) => t.id === id ? { ...t, ...fields } : t));
        setSaveStatus('saving');
        
        if (autosaveTimers.current[id]) clearTimeout(autosaveTimers.current[id]);
        autosaveTimers.current[id] = setTimeout(async () => {
            try {
                const updateData: any = {};
                if (fields.titulo !== undefined) updateData.titulo = fields.titulo;
                if (fields.contenido !== undefined) updateData.contenido = fields.contenido;
                if (fields.needs_review !== undefined) updateData.needs_review = fields.needs_review;

                await postAdminApi('/api/admin/tarjetas', { action: 'update_card', id, fields: updateData });
                setSaveStatus('saved');
                setTimeout(() => setSaveStatus('idle'), 2000);
            } catch (err) {
                console.error('Save error:', err);
                setSaveStatus('error');
            }
        }, 1500);
    };

    const handleManualSave = async () => {
        if (!selectedDoc || tarjetas.length === 0) return;
        setSaveStatus('saving');
        try {
            const updates = tarjetas.map((t, idx) => ({ id: t.id, documento_id: selectedDoc.id, titulo: t.titulo, contenido: t.contenido, orden: idx }));
            await postAdminApi('/api/admin/tarjetas', { action: 'upsert_cards', documento_id: selectedDoc.id, cards: updates });
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 3000);
        } catch (err) {
            console.error('Manual save error:', err);
            setSaveStatus('error');
        }
    };

    const persistCardOrder = async (newTs: any[]) => {
        if (!selectedDoc) return;
        setSaveStatus('saving');
        try {
            const ups = newTs.map((t, i) => ({ id: t.id, orden: i, documento_id: selectedDoc.id, titulo: t.titulo, contenido: t.contenido }));
            await postAdminApi('/api/admin/tarjetas', { action: 'upsert_cards', documento_id: selectedDoc.id, cards: ups });
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Reorder error:', err);
            setSaveStatus('error');
        }
    };

    const handleAddCard = async () => {
        if (!selectedDoc) return;
        const newCard = {
            id: crypto.randomUUID(),
            documento_id: selectedDoc.id,
            titulo: 'Nuevo Tema',
            contenido: '',
            orden: tarjetas.length,
            created_at: new Date().toISOString()
        };
        setTarjetas([...tarjetas, newCard]);
        setSelectedCardId(newCard.id);
        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/tarjetas', { action: 'add_card', card: newCard });
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Add card error:', err);
            setSaveStatus('error');
        }
    };

    const handleDeleteCard = async (id: any) => {
        if (!confirm('¿Seguro que quieres eliminar esta tarjeta?')) return;
        setTarjetas((prev: any[]) => prev.filter((t: any) => t.id !== id));
        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/tarjetas', { action: 'delete_card', id });
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Delete card error:', err);
            setSaveStatus('error');
        }
    };

    const handlePerfectCardWithIA = async (id: any) => {
        const tarjeta = tarjetas.find((t: any) => t.id === id);
        if (!tarjeta || !tarjeta.contenido) return;

        setIsProcessing(true);
        try {
            // Perfeccionar de manera determinística e instantánea:
            // Limpia asteriscos de OCR, organiza títulos ###, formatea listas y código,
            // y elimina interferencias o respuestas conversacionales no deseadas.
            const improvedText = normalizeCardContent(tarjeta.contenido);

            if (!improvedText) throw new Error("No se pudo procesar el contenido de la tarjeta");

            // Actualizar tarjeta actual
            updateLocalTarjeta(id, { contenido: improvedText });
            
            setSaveStatus("saved");
            setTimeout(() => setSaveStatus("idle"), 2000);
        } catch (err: any) {
            console.error("Error Perfect IA:", err);
            alert("Error al perfeccionar: " + (err.message || err));
        } finally {
            setIsProcessing(false);
        }
    };

    const runAsyncPdfStructureJob = async (s3Key: string, documentoId: string, asignatura: string, label: string) => {
        setIsProcessing(true);
        setActiveJob({ jobId: '', status: 'pending', label });
        try {
            const jobRes = await fetch('/api/jobs', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jobType: 'pdf_structure',
                    payload: {
                        s3Key,
                        asignatura,
                        documentoId,
                        mode: process.env.NODE_ENV === 'production' ? 'prod_api' : 'local_gpu',
                    },
                }),
            });
            const jobData = await jobRes.json();
            if (!jobRes.ok) throw new Error(jobData.error || 'No se pudo iniciar el procesado');

            const jobId = jobData.jobId as string;
            setActiveJob({ jobId, status: jobData.status || 'pending', label });

            for (let attempt = 0; attempt < 120; attempt++) {
                await new Promise((r) => setTimeout(r, 1500));
                const pollRes = await fetch(`/api/jobs/${jobId}`);
                if (!pollRes.ok) continue;
                const pollData = await pollRes.json();
                const status = pollData?.job?.status || 'processing';
                setActiveJob({ jobId, status, label });

                if (status === 'completed') {
                    await fetchTarjetas(documentoId);
                    await fetchDocuments();
                    setSaveStatus('saved');
                    setTimeout(() => setActiveJob(null), 3500);
                    return;
                }
                if (status === 'failed') {
                    throw new Error(pollData?.job?.error_message || 'El procesado del PDF falló');
                }
            }
            throw new Error('Tiempo de espera agotado consultando el job');
        } catch (err: any) {
            console.error('Error job PDF:', err);
            setActiveJob({ jobId: '', status: 'failed', label: `${label}: ${err.message || err}` });
            setSaveStatus('error');
        } finally {
            setIsProcessing(false);
        }
    };

    const handleRunDemoSample = async () => {
        const sampleDoc = documents.find((d: any) => d.carpeta === 'demo-muestra');
        if (!sampleDoc || !sampleDoc.url) {
            alert('No se encontró la unidad de muestra (demo-muestra).');
            return;
        }
        setSelectedFolder('demo-muestra');
        setSelectedDoc(sampleDoc);
        setNavLevel('temas');
        const s3Key = sampleDoc.url.replace(/^s3:\/\/[^/]+\//, '');
        await runAsyncPdfStructureJob(s3Key, sampleDoc.id, 'demo-muestra', sampleDoc.nombre);
    };

    const handlePublishDocument = async () => {
        if (!selectedDoc) return;
        setIsPublishing(true);
        try {
            const res = await postAdminApi('/api/admin/documents', {
                action: 'publish_document',
                id: selectedDoc.id,
            });
            setSelectedDoc((prev: any) => (prev ? { ...prev, estado: 'publicado' } : prev));
            setDocuments((prev: any[]) =>
                prev.map((d: any) => (d.id === selectedDoc.id ? { ...d, estado: 'publicado' } : d))
            );
            setTarjetas((prev: any[]) => prev.map((t: any) => ({ ...t, needs_review: false })));
            setSaveStatus('saved');
            alert(
                res.qdrantIndexed
                    ? `¡Unidad publicada para alumnos e indexada en Qdrant (${res.indexedCount} tarjetas)!`
                    : '¡Unidad publicada para alumnos! (Qdrant local no disponible en este momento).'
            );
        } catch (err: any) {
            console.error('Error publicando:', err);
            alert('Error al publicar la unidad: ' + (err.message || err));
            setSaveStatus('error');
        } finally {
            setIsPublishing(false);
        }
    };

    const handleAutoStructure = async () => {
        if (!selectedDoc) return;
        if (tarjetas.length > 0 && !confirm('Atención: La IA re-estructurará todo el documento y reemplazará las tarjetas actuales. ¿Deseas continuar?')) return;

        setIsProcessing(true);
        setToolsMenuOpen(false);
        try {
            if (selectedDoc.url && selectedDoc.url.startsWith('s3://')) {
                const s3Key = selectedDoc.url.replace(/^s3:\/\/[^/]+\//, '');
                await runAsyncPdfStructureJob(s3Key, selectedDoc.id, selectedDoc.carpeta || 'general', selectedDoc.nombre);
                return;
            }
            
            // 1. Llamar al endpoint seguro del servidor que delega en cerebro-py (PyMuPDF) y sincroniza con Supabase
            const res = await fetch('/api/admin/documents', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'structure',
                    doc_id: selectedDoc.id,
                    pdf_url: selectedDoc.url
                })
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Error al auto-estructurar');

            // 2. Refrescar tarjetas en la interfaz
            await fetchTarjetas(selectedDoc.id);
            await fetchDocuments();

            setSaveStatus('saved');
            alert(`¡Documento estructurado con éxito! Se han generado ${data.total || data.cards?.length || 0} tarjetas.`);
        } catch (err: any) {
            console.error('Error IA Auto-Estructurar:', err);
            alert('Error al estructurar el documento: ' + (err.message || err));
        } finally {
            setIsProcessing(false);
        }
    };

    const toggleCardSelection = (id: any) => {
        setSelectedBulkIds((prev: any) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const toggleSelectAll = () => {
        if (selectedBulkIds.size === tarjetas.length) setSelectedBulkIds(new Set());
        else setSelectedBulkIds(new Set(tarjetas.map((t: any) => t.id)));
    };

    const handleDeleteBulk = async () => {
        if (selectedBulkIds.size === 0) return;
        if (!confirm(`¿Estás seguro de eliminar las ${selectedBulkIds.size} tarjetas seleccionadas?`)) return;

        setSaveStatus('saving');
        try {
            const idsToDelete = Array.from(selectedBulkIds);
            await postAdminApi('/api/admin/tarjetas', { action: 'bulk_delete', ids: idsToDelete });
            
            setTarjetas((prev: any[]) => prev.filter((t: any) => !selectedBulkIds.has(t.id)));
            setSelectedBulkIds(new Set());
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Error bulk delete:', err);
            setSaveStatus('error');
        }
    };

    const handleVerifyBulk = async () => {
        const targetIds = selectedBulkIds.size > 0
            ? Array.from(selectedBulkIds)
            : tarjetas.filter((t: any) => t.needs_review).map((t: any) => t.id);
        if (targetIds.length === 0) return;

        setSaveStatus('saving');
        try {
            await postAdminApi('/api/admin/tarjetas', {
                action: 'bulk_verify',
                ids: targetIds,
                needs_review: false,
            });
            const idSet = new Set(targetIds);
            setTarjetas((prev: any[]) => prev.map((t: any) => idSet.has(t.id) ? { ...t, needs_review: false } : t));
            setSelectedBulkIds(new Set());
            setSaveStatus('saved');
            setTimeout(() => setSaveStatus('idle'), 2000);
        } catch (err) {
            console.error('Error bulk verify:', err);
            setSaveStatus('error');
        }
    };

    const toggleCollapse = (id: any) => {
        setCollapsedCards((prev: any) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleToggleCollapseAll = () => {
        if (collapsedCards.size === tarjetas.length) {
            setCollapsedCards(new Set());
        } else {
            setCollapsedCards(new Set(tarjetas.map((t: any) => t.id)));
        }
    };
    
    // LOGICA DE RESIZER DUAL
    const handleStartResizing = useCallback((mode: any, e: any) => {
        if(e) e.preventDefault();
        setResizingMode(mode);
    }, []);

    useEffect(() => {
        if (!resizingMode) return;

        const handleMouseMove = (e: any) => {
            if (resizingMode === 'pdf') {
                const containerWidth = window.innerWidth;
                const newWidth = ((containerWidth - e.clientX) / containerWidth) * 100;
                if (newWidth > 15 && newWidth < 80) setPdfWidth(newWidth);
            } else if (resizingMode === 'nav') {
                const newWidth = e.clientX;
                if (newWidth > 250 && newWidth < 800) setNavWidth(newWidth);
            }
        };

        const handleMouseUp = () => setResizingMode(null);

        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);
        return () => {
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };
    }, [resizingMode]);

    return (
        <AdminProtectedRoute>
            <div className="flex flex-col h-full w-full bg-[#fcfcfc] overflow-hidden text-slate-900 font-sans">
            {/* CABECERA GLOBAL INTEGRADA */}
            <header className="h-16 border-b border-slate-100 bg-white flex items-center px-8 justify-between shrink-0 z-[110] shadow-xs sticky top-0">
                <div className="flex items-center gap-6">
                    <a href="/dashboard" className="flex items-center gap-4 group/back">
                        <div className="w-10 h-10 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-center text-2xl shadow-sm group-hover/back:scale-110 transition-all">🏺</div>
                        <div className="flex flex-col">
                            <h1 className="font-extrabold text-base tracking-tight text-slate-800 leading-none">Admin <span className="text-medical-green-500 italic">Editor</span></h1>
                            <div className="flex items-center gap-2 mt-1">
                                <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
                                <span className="text-[9px] font-black uppercase text-slate-400 tracking-widest">En línea</span>
                            </div>
                        </div>
                    </a>
                </div>
                <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    title="Bloqueado temporalmente"
                    className="px-4 py-2 rounded-xl bg-slate-200 text-slate-400 font-black text-xs cursor-not-allowed select-none flex items-center gap-2 border border-slate-200"
                    >
                    <span>🔒</span>
                    <span>Datasets ML & Cerebro</span>
                </button>

                {/* ACCIONES Y ESTADO - DERECHA */}
                <div className="flex items-center gap-3">
                    <button onClick={handleAddCard} className="flex items-center gap-2 bg-slate-900 text-white px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-800 transition-all active:scale-95 shadow-md">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M12 4v16m8-8H4" /></svg>
                        NUEVA
                    </button>

                    <div className="relative">
                        <button onClick={() => setToolsMenuOpen(!toolsMenuOpen)} className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest border-2 transition-all ${toolsMenuOpen ? 'bg-medical-green-500 text-white border-medical-green-500' : 'bg-white text-medical-green-600 border-medical-green-100 hover:border-medical-green-500'}`}>
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                            IA
                        </button>
                        {toolsMenuOpen && (
                            <>
                                <div className="fixed inset-0 z-[110]" onClick={() => setToolsMenuOpen(false)}></div>
                                <div className="absolute right-0 mt-3 w-72 bg-white/90 backdrop-blur-xl border border-slate-100 rounded-[2rem] shadow-2xl z-[120] p-4 overflow-hidden animate-in fade-in zoom-in duration-200">
                                    <div className="p-4 mb-2 border-b border-slate-50 flex items-center gap-3 text-medical-green-600">
                                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5"><path d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9l-.707.707M12 18a6 6 0 100-12 6 6 0 000 12z" /></svg>
                                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Inteligencia Artificial</span>
                                    </div>
                                    <button onClick={handleAutoStructure} className="w-full text-left p-4 rounded-2xl hover:bg-medical-green-50 flex items-center gap-4 transition-all group/tool">
                                        <div className="w-10 h-10 rounded-xl bg-slate-50 group-hover/tool:bg-white flex items-center justify-center text-xl shadow-sm transition-all">🪄</div>
                                        <div className="flex-1">
                                            <div className="text-[11px] font-black uppercase text-slate-800 tracking-tight">Auto-Estructurar</div>
                                            <div className="text-[10px] text-slate-400 mt-0.5 whitespace-nowrap">Analizar y crear temas</div>
                                        </div>
                                    </button>
                                    <button onClick={() => {
                                        const cleaned = tarjetas.map(t => ({ ...t, contenido: t.contenido.replace(/\*\*\s*(.+?)\s*\*\*/gs, '**$1**') }));
                                        setTarjetas(cleaned); handleManualSave(); setToolsMenuOpen(false);
                                    }} className="w-full text-left p-4 rounded-2xl hover:bg-slate-50 flex items-center gap-4 transition-all group/tool">
                                        <div className="w-10 h-10 rounded-xl bg-slate-50 group-hover/tool:bg-white flex items-center justify-center text-xl shadow-sm transition-all">✨</div>
                                        <div className="flex-1">
                                            <div className="text-[11px] font-black uppercase text-slate-800 tracking-tight">Limpiar</div>
                                            <div className="text-[10px] text-slate-400 mt-0.5 whitespace-nowrap">Compactar negritas</div>
                                        </div>
                                    </button>
                                </div>
                            </>
                        )}
                    </div>

                    {isDemoTeacher && (
                        <button
                            onClick={handleRunDemoSample}
                            disabled={isProcessing}
                            className="bg-amber-500 text-white px-4 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-amber-600 shadow-md active:scale-95 transition-all disabled:opacity-50 shrink-0"
                            title="Ejecutar el pipeline de chunking sobre el PDF de muestra en S3"
                        >
                            {isProcessing ? 'Procesando Demo...' : 'Probar PDF Muestra (S3)'}
                        </button>
                    )}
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
                    <button onClick={handleManualSave} className="bg-medical-green-600 text-white px-5 py-2.5 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-medical-green-700 shadow-md active:scale-95 transition-all">GUARDAR</button>
                    
                    <button 
                        onClick={handleLogout}
                        className="bg-slate-100 text-slate-400 hover:text-red-600 hover:bg-red-50 p-2.5 rounded-2xl transition-all shadow-sm group/logout"
                        title="Cerrar Sesión Segura"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 group-hover/logout:scale-110 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                    </button>
                    
                    <div className="flex flex-col items-center justify-center border-l border-slate-100 pl-3">
                        <span className={`w-2.5 h-2.5 rounded-full ${saveStatus === 'saving' ? 'bg-orange-500 animate-pulse' : saveStatus === 'saved' ? 'bg-medical-green-500' : 'bg-slate-200 shadow-inner'}`} />
                        <span className="text-[7px] font-bold uppercase text-slate-400 tracking-[0.2em] mt-0.5">Sync</span>
                    </div>
                </div>
            </header>

            {/* BANNER MODO DEMO PROFESOR */}
            {isDemoTeacher && (
                <div className="bg-amber-50 border-b border-amber-200 px-6 py-2 flex items-center justify-between text-xs text-amber-900">
                    <div className="flex items-center gap-2 font-semibold">
                        <span className="px-2 py-0.5 rounded bg-amber-200/80 text-[10px] font-black uppercase tracking-wider">Modo Demo Profesor</span>
                        <span>Lectura en el temario real. No se permite subir PDFs externos ni borrar unidades; usa <strong>Probar PDF Muestra (S3)</strong> para ver el chunking en vivo.</span>
                    </div>
                </div>
            )}

            {/* NAVEGADOR HORIZONTAL DEDICADO PARA FORMATO DE TEXTO */}
            <div className="h-13 border-b border-slate-200/80 bg-slate-50/90 backdrop-blur-md flex items-center px-6 justify-center shrink-0 z-[105] shadow-xs">
                <div className="flex items-center gap-1 bg-white/90 p-1 rounded-2xl border border-slate-200/80 shadow-sm overflow-x-auto custom-scrollbar max-w-full">
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBold().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('bold') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-bold'}`} title="Negrita (B)">B</button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleItalic().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('italic') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 italic font-serif text-base'}`} title="Cursiva (I)">I</button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleUnderline().run(); }} className={`w-8 h-8 rounded-xl transition-all underline underline-offset-2 ${activeEditorState?.isActive('underline') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-semibold'}`} title="Subrayado (Ctrl+U)">U</button>
                     {([2, 3, 4, 5, 6] as const).map((level) => (
                         <button
                             key={level}
                             onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleHeading({ level }).run(); }}
                             className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('heading', { level }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-black text-[11px]'}`}
                             title={`Encabezado H${level}`}
                         >
                             H{level}
                         </button>
                     ))}
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleHighlight().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('highlight') ? 'bg-yellow-400 text-slate-900 shadow-md font-bold' : 'hover:bg-slate-100 text-slate-600'}`} title="Resaltado amarillo">✨</button>
                     
                     <div className="w-px h-4 bg-slate-200 mx-1"></div>
                     
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBulletList().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('bulletList') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Lista de Viñetas">
                        <svg className="h-4 w-4 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                            <circle cx="4.5" cy="6" r="1.5" fill="currentColor" stroke="none" />
                            <circle cx="4.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
                            <circle cx="4.5" cy="18" r="1.5" fill="currentColor" stroke="none" />
                            <path strokeLinecap="round" d="M9 6h11M9 12h11M9 18h11" />
                        </svg>
                     </button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleOrderedList().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('orderedList') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Lista Numerada">
                        <ListOrdered className="h-4 w-4 mx-auto" strokeWidth={2.25} />
                     </button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().toggleBlockquote().run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('blockquote') ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600 font-serif text-lg font-bold'}`} title="Cita en Bloque">”</button>
                     
                     <div className="w-px h-4 bg-slate-200 mx-1"></div>
                     
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('left').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'left' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Alinear a la Izquierda"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M4 12h10M4 18h16" /></svg></button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('center').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'center' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Alinear al Centro"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M7 12h10M4 18h16" /></svg></button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().setTextAlign('justify').run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive({ textAlign: 'justify' }) ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Texto Justificado"><svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg></button>
                     
                     <div className="w-px h-4 bg-slate-200 mx-1"></div>
                     
                     {/* TABLAS - CONTEXTUAL */}
                     <div className="relative flex items-center gap-1">
                        <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().insertTable({ rows: 2, cols: 3 }).run(); }} className={`w-8 h-8 rounded-xl transition-all ${activeEditorState?.isActive('table') ? 'bg-medical-green-500 text-white shadow-md' : 'hover:bg-slate-100 text-slate-600'}`} title="Insertar Tabla">
                            <svg className="h-3.5 w-3.5 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 10h18M3 14h18m-9-4v8" /></svg>
                        </button>
                        
                        {activeEditorState?.isActive('table') && (
                            <div className="flex items-center gap-1 animate-in fade-in slide-in-from-left-2 duration-300 ml-1 border-l border-slate-200 pl-1.5">
                                <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().addRowAfter().run(); }} className="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-medical-green-600 transition-all flex items-center justify-center" title="Añadir Fila">
                                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 12h18M12 3v18" /></svg>
                                </button>
                                <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().addColumnAfter().run(); }} className="w-7 h-7 rotate-90 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-medical-green-600 transition-all flex items-center justify-center" title="Añadir Columna">
                                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M3 12h18M12 3v18" /></svg>
                                </button>
                                <div className="w-px h-3.5 bg-slate-200 mx-0.5"></div>
                                <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().deleteRow().run(); }} className="w-7 h-7 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-500 transition-all flex items-center justify-center" title="Borrar Fila">
                                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M6 18L18 6M6 6l12 12" /></svg>
                                </button>
                                <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().deleteTable().run(); }} className="w-7 h-7 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-500 transition-all flex items-center justify-center" title="Eliminar Tabla">
                                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                </button>
                            </div>
                        )}
                     </div>

                     <div className="w-px h-4 bg-slate-200 mx-1"></div>

                     {/* LIMPIAR FORMATO / DESHACER / REHACER */}
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().unsetAllMarks().clearNodes().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all" title="Limpiar todo el formato">🧹</button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().undo().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all font-bold text-xs" title="Deshacer (Ctrl+Z)">↩️</button>
                     <button onMouseDown={e => { e.preventDefault(); activeEditorRef.current?.chain().focus().redo().run(); }} className="w-8 h-8 rounded-xl hover:bg-slate-100 text-slate-500 transition-all font-bold text-xs" title="Rehacer (Ctrl+Y)">↪️</button>
                </div>
            </div>

            <div className="flex flex-1 overflow-hidden">
                {/* PANEL 1: NAV (RESIZABLE) */}
                <div 
                    style={{ width: sidebarOpen ? `${navWidth}px` : '0px' }}
                    className={`h-full bg-white border-r border-slate-100 flex flex-col shrink-0 transition-[width] duration-500 z-50 ${sidebarOpen ? '' : 'overflow-hidden'}`}
                >
                <div className="p-10 border-b border-slate-50 shrink-0 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-6">
                        <div className="w-14 h-14 rounded-[2rem] bg-slate-50 border-2 border-slate-100 flex items-center justify-center text-4xl shadow-sm">🏺</div>
                        <div>
                            <h2 className="text-[14px] font-black uppercase tracking-[0.4em]">Alquimia</h2>
                            <p className="text-[10px] font-black text-medical-green-600 uppercase tracking-widest mt-1">Admin Panel</p>
                        </div>
                    </div>
                    {!isDemoTeacher && (
                        <div className="flex items-center gap-2">
                            {/* BOTÓN CREAR CARPETA */}
                            <button
                                onClick={handleCreateAsignatura}
                                className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center text-slate-400 border border-slate-100 hover:bg-slate-900 hover:text-white transition-all shadow-sm shrink-0"
                                title="Crear nueva asignatura"
                            >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M9 13h6m-3-3v6m-9 1V7a2 2 0 012-2h6l2 2h6a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>
                            </button>
                            {/* BOTÓN SUBIR PDF MUNDIAL */}
                            <button
                                onClick={() => triggerUpload(null)}
                                disabled={isUploading}
                                className="w-10 h-10 rounded-xl bg-medical-green-50 flex items-center justify-center text-medical-green-600 border border-medical-green-100 hover:bg-medical-green-500 hover:text-white transition-all shadow-sm shrink-0"
                                title="Subir nuevo PDF"
                            >
                                {isUploading ? (
                                    <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
                                ) : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
                                )}
                            </button>
                        </div>
                    )}
                    <input type="file" ref={fileInputRef} onChange={handleFileUpload} accept=".pdf" className="hidden" />
                </div>
                <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4">
                    {/* VISTA NIVEL 1: ASIGNATURAS */}
                    {navLevel === 'asignaturas' && (
                        <div className="space-y-3 animate-in fade-in duration-300">
                            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                                <span className="text-[10px] font-black uppercase text-slate-400 tracking-[0.2em]">Asignaturas ({groupedDocs.length})</span>
                                <button onClick={handleCreateAsignatura} className="text-[9px] font-black uppercase text-medical-green-700 bg-medical-green-50 hover:bg-medical-green-100 border border-medical-green-200 px-2.5 py-1 rounded-lg transition-all" title="Crear nueva asignatura">
                                    + Nueva
                                </button>
                            </div>
                            {groupedDocs.map(([folder, docs]) => (
                                <div key={folder} className="group/folder flex items-center justify-between p-4 rounded-2xl bg-white border border-slate-200/80 shadow-sm hover:border-medical-green-500 hover:shadow-md transition-all cursor-pointer" onClick={() => { setSelectedFolder(folder); setNavLevel('unidades'); }}>
                                    <div className="flex items-center gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-xl bg-medical-green-50 text-medical-green-600 border border-medical-green-100 flex items-center justify-center font-black shrink-0">
                                            📚
                                        </div>
                                        <div className="flex flex-col min-w-0">
                                            <span className="text-[11px] font-black uppercase tracking-wider text-slate-800 truncate">{folder}</span>
                                            <span className="text-[9px] font-bold text-slate-400 mt-0.5">{docs.length} Unidades</span>
                                        </div>
                                    </div>
                                    {!isDemoTeacher && (
                                        <div className="flex items-center gap-1 shrink-0">
                                            <button 
                                                onClick={(e) => { e.stopPropagation(); triggerUpload(folder); }} 
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-medical-green-600 hover:bg-medical-green-50 transition-all opacity-0 group-hover/folder:opacity-100"
                                                title="Subir PDF a esta asignatura"
                                            >
                                                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M12 4v16m8-8H4" /></svg>
                                            </button>
                                            <button 
                                                onClick={(e) => { e.stopPropagation(); handleDeleteAsignatura(folder); }} 
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition-all opacity-0 group-hover/folder:opacity-100"
                                                title="Eliminar asignatura"
                                            >
                                                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                            </button>
                                            <svg className="h-4 w-4 text-slate-300 group-hover/folder:text-medical-green-500 transition-colors ml-1" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M9 5l7 7-7 7" /></svg>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}

                    {/* VISTA NIVEL 2: UNIDADES (DOCS) */}
                    {navLevel === 'unidades' && selectedFolder && (
                        <div className="space-y-3 animate-in fade-in duration-300">
                            {/* CABECERA RETORNO A ASIGNATURAS */}
                            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                                <button onClick={() => setNavLevel('asignaturas')} className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-medical-green-700 hover:text-medical-green-900 transition-colors bg-medical-green-50 border border-medical-green-100 px-3 py-1.5 rounded-xl shadow-sm">
                                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M15 19l-7-7 7-7" /></svg>
                                    Asignaturas
                                </button>
                                <button onClick={() => triggerUpload(selectedFolder)} className="p-1.5 px-3 rounded-xl bg-medical-green-500 text-white hover:bg-medical-green-600 shadow-sm transition-all text-[9px] font-black uppercase tracking-wider flex items-center gap-1">
                                    + Subir PDF
                                </button>
                            </div>

                            <div className="px-1 py-1">
                                <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1">{selectedFolder}</span>
                                <span className="text-[9px] font-bold text-slate-400 block mb-2">{((groupedDocs.find(([f]) => f === selectedFolder) || [])[1] || []).length} Unidades</span>
                            </div>

                            {/* LISTA DE UNIDADES DE LA ASIGNATURA */}
                            <div className="space-y-2">
                                {((groupedDocs.find(([f]) => f === selectedFolder) || [])[1] || []).map((doc: any) => (
                                    <DocItem 
                                        key={doc.id} 
                                        doc={doc} 
                                        isSelected={selectedDoc?.id === doc.id} 
                                        onSelect={(d: any) => { handleSelectDoc(d); }} 
                                        onRename={renameDoc} 
                                        onDelete={handleDeleteDoc} 
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* VISTA NIVEL 3: TEMAS / TARJETAS */}
                    {navLevel === 'temas' && selectedDoc && (
                        <div className="space-y-3 animate-in fade-in duration-300">
                            {/* CABECERA RETORNO A UNIDADES */}
                            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                                <button onClick={() => setNavLevel('unidades')} className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-medical-green-700 hover:text-medical-green-900 transition-colors bg-medical-green-50 border border-medical-green-100 px-3 py-1.5 rounded-xl shadow-sm">
                                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M15 19l-7-7 7-7" /></svg>
                                    Unidades
                                </button>
                                <div className="flex items-center gap-1 flex-wrap justify-end">
                                    <button onClick={toggleSelectAll} className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-slate-100 text-slate-600 hover:bg-slate-200">
                                        {selectedBulkIds.size === tarjetas.length ? 'Ninguno' : 'Todos'}
                                    </button>
                                    {(selectedBulkIds.size > 0 || tarjetas.some((t: any) => t.needs_review)) && (
                                        <button
                                            onClick={handleVerifyBulk}
                                            className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white transition-all"
                                            title={selectedBulkIds.size > 0 ? 'Verificar tarjetas seleccionadas' : 'Verificar todas las tarjetas pendientes'}
                                        >
                                            {selectedBulkIds.size > 0 ? `Verificar (${selectedBulkIds.size})` : 'Verificar todo'}
                                        </button>
                                    )}
                                    {selectedBulkIds.size > 0 && (
                                        <button onClick={handleDeleteBulk} className="px-2 py-1 rounded-lg text-[9px] font-bold uppercase bg-red-50 text-red-600 hover:bg-red-600 hover:text-white">
                                            Borrar ({selectedBulkIds.size})
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="px-1">
                                <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider block mb-1 truncate">{selectedDoc.nombre}</span>
                                <span className="text-[9px] font-bold text-slate-400 block mb-2">{tarjetas.length} Temas</span>
                            </div>

                            {/* LISTA DND DE TEMAS DE LA UNIDAD */}
                            <DndContext sensors={sensors} onDragEnd={async (event) => {
                                const { active, over } = event; if (!over || active.id === over.id) return;
                                const oldIdx = tarjetas.findIndex(t => t.id === active.id); const newIdx = tarjetas.findIndex(t => t.id === over.id);
                                const newTs = arrayMove(tarjetas, oldIdx, newIdx); setTarjetas(newTs);
                                await persistCardOrder(newTs);
                            }}>
                                <SortableContext items={tarjetas.map(t => t.id)} strategy={verticalListSortingStrategy}>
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
                                                onToggleSelect={toggleCardSelection}
                                                onDelete={handleDeleteCard}
                                                onSelect={() => handleSelectCard(t.id)} 
                                            />
                                        ))}
                                    </div>
                                </SortableContext>
                            </DndContext>
                        </div>
                    )}
                </div>
            </div>
            
            {/* RESIZER IZQUIERDO */}
            {sidebarOpen && (
                <div 
                    onMouseDown={(e) => handleStartResizing('nav', e)}
                    className={`w-[6px] h-full cursor-col-resize hover:bg-medical-green-400 bg-slate-100 transition-colors z-[60] active:bg-medical-green-600 shrink-0 relative flex items-center justify-center`}
                >
                    <div className="w-[1px] h-10 bg-slate-300 rounded-full"></div>
                </div>
            )}

            {/* PANEL 3: EDITOR UNIFICADO */}
            <div className="flex-1 h-full flex flex-col overflow-hidden bg-[#fdfcfb]">
                {/* EDITOR HEADER CON BREADCRUMB, PAGINACIÓN RÁPIDA Y TOGGLE */}
                <div className="h-14 px-8 border-b border-slate-200/80 flex items-center justify-between bg-white/80 backdrop-blur-md z-[100] shrink-0 gap-6 shadow-sm">
                    <div className="flex items-center gap-4 min-w-0">
                        <button onClick={() => setSidebarOpen(!sidebarOpen)} className="w-9 h-9 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-center text-slate-500 hover:bg-slate-900 hover:text-white transition-all shadow-sm shrink-0" title={sidebarOpen ? "Ocultar Navegación (Modo Enfoque)" : "Mostrar Navegación"}>
                            <svg className={`h-4 w-4 transition-transform ${sidebarOpen ? '' : 'rotate-180'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M11 19l-7-7 7-7" /></svg>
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
                                    <span className={`px-2 py-0.5 rounded-lg text-[9px] font-black uppercase tracking-wider shrink-0 border ${
                                        selectedDoc.estado === 'borrador'
                                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    }`}>
                                        {selectedDoc.estado === 'borrador' ? 'Borrador' : 'Publicado'}
                                    </span>
                                    {selectedDoc.estado === 'borrador' && (() => {
                                        const pendingCount = tarjetas.filter((t: any) => t.needs_review).length;
                                        const verifiedCount = tarjetas.length - pendingCount;
                                        const canPublish = tarjetas.length > 0 && pendingCount === 0 && !isPublishing;
                                        return (
                                            <>
                                                <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[9px] font-bold uppercase tracking-wider shrink-0">
                                                    {verifiedCount}/{tarjetas.length} verificadas
                                                </span>
                                                {pendingCount > 0 && (
                                                    <button
                                                        onClick={handleVerifyBulk}
                                                        className="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white text-[10px] font-black uppercase tracking-wider transition-all shrink-0"
                                                        title={selectedBulkIds.size > 0 ? `Verificar las ${selectedBulkIds.size} tarjetas seleccionadas` : 'Marcar todas las tarjetas como verificadas'}
                                                    >
                                                        {selectedBulkIds.size > 0 ? `Verificar (${selectedBulkIds.size})` : 'Verificar todo'}
                                                    </button>
                                                )}
                                                <button
                                                    onClick={handlePublishDocument}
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
                                        Tema #{tarjetas.findIndex(t => t.id === selectedCardId) + 1}
                                    </span>
                                </>
                            )}
                        </div>
                    </div>

                    {/* PAGINACIÓN RÁPIDA Y ESTADO */}
                    {selectedDoc && tarjetas.length > 0 && (
                        <div className="flex items-center gap-3 shrink-0">
                            {selectedDoc.url && (
                                <button
                                    onClick={() => togglePdfSync()}
                                    className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all flex items-center gap-1.5 border shadow-sm ${
                                        pdfSyncEnabled 
                                            ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/25" 
                                            : "bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                                    }`}
                                    title={pdfSyncEnabled ? "Desactivar resaltado automático en PDF" : "Activar resaltado automático en PDF"}
                                >
                                    <div className={`w-2 h-2 rounded-full transition-all ${pdfSyncEnabled ? "bg-emerald-500 shadow-[0_0_8px_#10b981]" : "bg-slate-400"}`} />
                                    <span>{pdfSyncEnabled ? "Sincronizar PDF: ON" : "Sincronizar PDF: OFF"}</span>
                                </button>
                            )}
                            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/60 p-1 rounded-xl shadow-inner">
                                <button
                                    disabled={tarjetas.findIndex(t => t.id === selectedCardId) <= 0}
                                    onClick={() => {
                                        const idx = tarjetas.findIndex(t => t.id === selectedCardId);
                                        if (idx > 0) handleSelectCard(tarjetas[idx - 1].id);
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-900 hover:text-white text-[10px] font-black uppercase tracking-wider disabled:opacity-30 disabled:pointer-events-none transition-all flex items-center gap-1 shadow-sm"
                                >
                                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3"><path d="M15 19l-7-7 7-7" /></svg>
                                    Anterior
                                </button>
                                <span className="text-[10px] font-black text-slate-500 px-2">
                                    {tarjetas.findIndex(t => t.id === selectedCardId) + 1} / {tarjetas.length}
                                </span>
                                <button
                                    disabled={tarjetas.findIndex(t => t.id === selectedCardId) >= tarjetas.length - 1}
                                    onClick={() => {
                                        const idx = tarjetas.findIndex(t => t.id === selectedCardId);
                                        if (idx >= 0 && idx < tarjetas.length - 1) handleSelectCard(tarjetas[idx + 1].id);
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

                {/* BARRA DE PROGRESO DE PROCESADO PDF (ETAPA B3) */}
                {activeJob && (
                    <div className={`px-6 py-2.5 border-b flex items-center justify-between text-xs font-bold ${
                        activeJob.status === 'failed'
                            ? 'bg-red-50 border-red-200 text-red-700'
                            : activeJob.status === 'completed'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}>
                        <div className="flex items-center gap-3 min-w-0">
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                activeJob.status === 'failed'
                                    ? 'bg-red-500'
                                    : activeJob.status === 'completed'
                                        ? 'bg-emerald-500'
                                        : 'bg-amber-500 animate-pulse'
                            }`} />
                            <span className="truncate">
                                {activeJob.status === 'pending' && `Encolando PDF (${activeJob.label})...`}
                                {activeJob.status === 'processing' && `Estructurando ${activeJob.label} con IA (4 capas + verificación numérica)...`}
                                {activeJob.status === 'completed' && `¡${activeJob.label} estructurado en borrador y listo para revisión!`}
                                {activeJob.status === 'failed' && `Error procesando ${activeJob.label}`}
                            </span>
                        </div>
                        <button
                            onClick={() => setActiveJob(null)}
                            className="text-[10px] uppercase tracking-wider opacity-70 hover:opacity-100 ml-4 shrink-0"
                        >
                            Cerrar
                        </button>
                    </div>
                )}

                {/* CONTENEDOR PRINCIPAL DEL EDITOR (BARRA LATERAL IZQ + SCROLL CENTRAL) */}
                <div className="flex-1 relative flex flex-col overflow-hidden">
                    {/* BOTONES FLOTANTES (POST-IT) - FIJOS AL DIVISOR DERECHO (JUNTO AL PDF) */}
                    {selectedDoc && (
                        <div className="absolute right-0 top-12 z-[220] flex flex-col gap-0.5 pointer-events-none">
                            {selectedDoc.url && (
                                <button 
                                    onClick={() => setShowPdf(!showPdf)} 
                                    className={`pointer-events-auto flex flex-col items-center justify-center gap-1.5 w-12 py-5 rounded-l-2xl border border-r-0 shadow-lg transition-all active:scale-95 group ${showPdf ? 'bg-slate-900 border-slate-900 text-white' : 'bg-medical-green-500 border-medical-green-500 text-white hover:w-14 hover:pl-2'}`}
                                    title="Visor PDF"
                                >
                                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /><path d="M9 13h6m-6 4h6m-6-8h1" /></svg>
                                    <span className="text-[7px] font-black uppercase tracking-tight">Visor</span>
                                </button>
                            )}
                            <button 
                                onClick={handleToggleCollapseAll} 
                                className="pointer-events-auto flex flex-col items-center justify-center gap-1.5 w-12 py-5 rounded-l-2xl bg-white border border-r-0 border-slate-100 text-slate-400 hover:text-slate-900 hover:border-slate-300 hover:w-14 hover:pl-2 shadow-md transition-all active:scale-95"
                                title={collapsedCards.size === tarjetas.length ? "Expandir Todo" : "Colapsar Todo"}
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

                    {/* AREA DE SCROLL DE TARJETAS */}
                    <div ref={editorScrollContainerRef}  className="flex-1 overflow-y-auto p-12 custom-scrollbar relative">
                        {isProcessing && (
                            <div className="absolute inset-0 bg-white/60 backdrop-blur-[2px] z-[200] flex flex-col items-center justify-center animate-in fade-in duration-500">
                                <div className="w-24 h-24 rounded-[2.5rem] bg-white shadow-2xl flex items-center justify-center mb-8 border border-slate-100">
                                    <div className="w-12 h-12 border-4 border-medical-green-500 border-t-transparent rounded-full animate-spin"></div>
                                </div>
                                <h3 className="text-xl font-black uppercase tracking-[0.3em] text-slate-800">Alquimizando...</h3>
                                <p className="text-slate-400 text-sm mt-4 font-medium italic">La IA está estructurando tu contenido</p>
                            </div>
                        )}

                        {(resizingMode === 'nav') && (
                            <div className="absolute inset-0 z-[210] cursor-col-resize" />
                        )}

                        {selectedDoc ? (
                            <div className="max-w-4xl mx-auto space-y-16 pb-96">
                                <DndContext sensors={sensors} modifiers={[restrictToVerticalAxis]} onDragEnd={async (event) => {
                                    const { active, over } = event; if (!over || active.id === over.id) return;
                                    const oldIdx = tarjetas.findIndex(t => t.id === active.id); const newIdx = tarjetas.findIndex(t => t.id === over.id);
                                    const newTs = arrayMove(tarjetas, oldIdx, newIdx); setTarjetas(newTs);
                                    await persistCardOrder(newTs);
                                }}>
                                    <SortableContext items={tarjetas.map(t => t.id)} strategy={verticalListSortingStrategy}>
                                        {tarjetas.map((t, i) => (
                                            <SortableCard 
                                                key={t.id} 
                                                t={t} 
                                                index={i} 
                                                selectedCardId={selectedCardId} 
                                                setSelectedCardId={setSelectedCardId}
                                                updateLocalTarjeta={updateLocalTarjeta}
                                                deleteTarjeta={handleDeleteCard}
                                                onSplitIA={handlePerfectCardWithIA}
                                                previewModes={previewModes}
                                                setPreviewModes={setPreviewModes}
                                                activeEditorRef={activeEditorRef}
                                                setActiveEditorState={setActiveEditorState}
                                                isCollapsed={collapsedCards.has(t.id)}
                                                toggleCollapse={toggleCollapse}
                                                ref={el => { cardRefs.current[t.id] = el; }}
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

            {/* EJE VERTICAL (RESIZER DERECHA - PDF) */}
            {showPdf && (
                <div 
                    onMouseDown={(e) => handleStartResizing('pdf', e)}
                    className={`w-[6px] h-full cursor-col-resize hover:bg-medical-green-400 bg-slate-200 transition-colors z-[100] active:bg-medical-green-600 shrink-0 relative flex items-center justify-center`}
                    title="Arrastra para redimensionar"
                >
                    <div className="w-[1px] h-10 bg-white/50 rounded-full"></div>
                </div>
            )}

            {/*/* PANEL 4: PDF VIEWER (SIDE-BY-SIDE RESIZABLE) */}
            {showPdf && selectedDoc?.url && (() => {
                const activeAdminCard = tarjetas.find((t: any) => t.id === selectedCardId) || tarjetas[0];
                const activeIndex = tarjetas.findIndex((t: any) => t.id === (activeAdminCard?.id));
                
                return (
                    <div 
                        style={{ width: `${pdfWidth}%` }} 
                        className="border-l border-slate-800 bg-slate-900 h-full flex flex-col relative z-[90] shrink-0"
                    >
                        <div className="h-14 px-4 border-b border-slate-800 bg-slate-950 flex items-center justify-between shrink-0 gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${pdfSyncEnabled ? "bg-emerald-500/20 text-emerald-400" : "bg-slate-800 text-slate-400"}`}>
                                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /><path d="M9 13h6m-6 4h6m-6-8h1" /></svg>
                                </div>
                                <div className="min-w-0">
                                    <span className={`text-[10px] font-black uppercase tracking-widest block ${pdfSyncEnabled ? "text-emerald-400" : "text-slate-400"}`}>
                                        {pdfSyncEnabled ? "PDF Sincronizado (ON)" : "Visor PDF (Estándar)"}
                                    </span>
                                    <span className="text-xs text-slate-200 font-bold truncate block max-w-[180px]">
                                        Tarjeta {activeIndex + 1}: {activeAdminCard?.titulo || "Documento"}
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    onClick={() => togglePdfSync()}
                                    className={`px-2.5 py-1 rounded-xl text-[10px] font-bold border transition-all flex items-center gap-1.5 ${
                                        pdfSyncEnabled
                                            ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30"
                                            : "bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700 hover:text-slate-200"
                                    }`}
                                    title={pdfSyncEnabled ? "Desactivar sincronización de resaltado" : "Activar sincronización de resaltado"}
                                >
                                    <div className={`w-2 h-2 rounded-full ${pdfSyncEnabled ? "bg-emerald-400 shadow-[0_0_6px_#10b981]" : "bg-slate-500"}`} />
                                    <span>{pdfSyncEnabled ? "Sincronizado: ON" : "Sincronizado: OFF"}</span>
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
                        <div className={`flex-1 bg-slate-900 overflow-hidden relative ${resizingMode ? "pointer-events-none" : ""}`}>
                            <PdfCanvasViewer
                                pdfUrl={selectedDoc.url}
                                cardTitle={activeAdminCard?.titulo || ""}
                                cardContent={activeAdminCard?.contenido || ""}
                                cardIndex={activeIndex}
                                enableHighlight={pdfSyncEnabled}
                                onToggleHighlight={togglePdfSync}
                                className="w-full h-full"
                            />
                        </div>
                    </div>
                );
            })()}
        </div>
        <style dangerouslySetInnerHTML={{ 
            __html: `
                .custom-scrollbar::-webkit-scrollbar { width: 5px; } 
                .custom-scrollbar::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }
                
                /* List & Paragraph Styles for Preview */
                .card-preview p { margin-bottom: 1.25rem; font-size: 1rem; color: #334155; line-height: 1.7; }
                .card-preview h3 { font-size: 1.3rem; font-weight: 700; margin: 1.5rem 0 0.75rem; color: #1e293b; letter-spacing: -0.01em; }
                .card-preview strong { color: #0f172a; font-weight: 700; }
                .card-preview mark { background-color: #fef08a; border-radius: 4px; padding: 2px 6px; font-weight: 600; color: #854d0e; }
                .card-preview blockquote { border-left: 4px solid #10b981; padding-left: 1rem; margin: 1.25rem 0; font-style: italic; color: #475569; background: #f8fafc; padding-top: 0.5rem; padding-bottom: 0.5rem; border-radius: 0 8px 8px 0; }
                .card-preview ul { list-style-type: disc !important; padding-left: 1.5rem !important; margin-bottom: 1.25rem !important; }
                .card-preview ol { list-style-type: decimal !important; padding-left: 1.5rem !important; margin-bottom: 1.25rem !important; }
                .card-preview li { font-size: 0.95rem; color: #475569; margin-bottom: 0.4rem; display: list-item !important; }
                .card-preview table { border-collapse: collapse; width: 100%; margin: 1.5rem 0; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden; }
                .card-preview th, .card-preview td { border: 1px solid #e2e8f0; padding: 10px 14px; font-size: 0.85rem; }
                .card-preview th { font-weight: 700; background-color: #f1f5f9; color: #1e293b; text-transform: uppercase; letter-spacing: 0.04em; }
            ` 
        }} />
        {/* Modal de Prompt (Sustituto de window.prompt) mediante Portal */}
        {promptModal.isOpen && typeof window !== 'undefined' && typeof document !== 'undefined' && createPortal(
            <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
                <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
                    <div className="p-6 border-b border-slate-100 flex items-center gap-4 bg-slate-50/50">
                        <div className="w-10 h-10 rounded-xl bg-medical-green-50 text-medical-green-600 flex items-center justify-center shrink-0">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                        </div>
                        <div>
                            <h3 className="text-[10px] font-black tracking-[0.2em] uppercase text-medical-green-600">Alquimia LMS</h3>
                            <p className="text-sm font-bold text-slate-800 mt-0.5">{promptModal.title}</p>
                        </div>
                    </div>
                    <div className="p-6">
                        <input 
                            autoFocus
                            id="prompt-modal-input"
                            type="text"
                            defaultValue={promptModal.defaultValue}
                            onKeyDown={(e) => { 
                                if(e.key === 'Enter') promptModal.onConfirm(e.currentTarget.value); 
                                if(e.key === 'Escape') promptModal.onCancel(); 
                            }}
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-700 outline-none focus:border-medical-green-500 focus:bg-white transition-all shadow-inner font-medium placeholder:text-slate-400"
                        />
                    </div>
                    <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
                        <button onClick={promptModal.onCancel} className="px-5 py-2.5 rounded-xl text-[10px] font-bold text-slate-500 hover:bg-slate-200 transition-all uppercase tracking-[0.15em]">Cancelar</button>
                        <button onClick={() => {
                            const el = document.getElementById('prompt-modal-input') as HTMLInputElement | null;
                            const val = el ? el.value : '';
                            promptModal.onConfirm(val);
                        }} className="px-5 py-2.5 rounded-xl text-[10px] font-black text-white bg-medical-green-600 hover:bg-medical-green-700 shadow-md transition-all uppercase tracking-[0.15em]">Confirmar</button>
                    </div>
                </div>
            </div>,
            document.body
        )}
        {/* MODAL VISOR DE DATASETS ML & CEREBRO */}
        <DatasetViewerModal
            isOpen={isDatasetModalOpen}
            onClose={() => setIsDatasetModalOpen(false)}
            asignatura="alimentacion-equilibrada"
            unit="UD1"
        />
        </div>
        </AdminProtectedRoute>
    );
};

export default DocumentEditor;

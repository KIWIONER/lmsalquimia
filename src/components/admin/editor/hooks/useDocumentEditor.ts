'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { Editor } from '@tiptap/react';
import { createClient as createBrowserSupabase } from '@/lib/supabase/client';
import { splitIntoBlocks } from '@/lib/domain/content';
import { getErrorMessage } from '@/lib/shared/errors';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';
import type {
  AdminDocument,
  AdminCard,
  PreviewMode,
  PromptModalState,
  SaveStatus,
  NavLevel,
  ResizingMode,
  AdminRole,
  ActiveJob,
  AdminApiEndpoint,
  AdminApiResponse,
} from '../types';

export interface EditorNotice {
  type: 'info' | 'success' | 'warning' | 'error';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function formatMutationWarnings(res: Pick<AdminApiResponse, 'qdrantWarning' | 's3Warning'>): string[] {
  const warnings: string[] = [];
  if (res.qdrantWarning) warnings.push(`Buscador del curso: ${res.qdrantWarning}`);
  if (res.s3Warning) warnings.push(`Almacenamiento de archivos: ${res.s3Warning}`);
  return warnings;
}

export function useDocumentEditor() {
  const [documents, setDocuments] = useState<AdminDocument[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<AdminDocument | null>(null);
  const [tarjetas, setTarjetas] = useState<AdminCard[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [previewModes, setPreviewModes] = useState<Record<string, PreviewMode>>({});
  const [activeEditorState, setActiveEditorState] = useState<Editor | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveJob | null>(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [pdfSyncEnabled, setPdfSyncEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('alquimia_pdf_sync_enabled') === 'true';
    }
    return false;
  });
  const [isDatasetModalOpen, setIsDatasetModalOpen] = useState(false);
  const [pdfWidth, setPdfWidth] = useState(45);
  const [navWidth, setNavWidth] = useState(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return Math.max(260, window.innerWidth - 24);
    }
    return 400;
  });
  const [resizingMode, setResizingMode] = useState<ResizingMode>(null);
  const [navLevel, setNavLevel] = useState<NavLevel>('asignaturas');
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [notice, setNotice] = useState<EditorNotice | null>(null);
  const [promptModal, setPromptModal] = useState<PromptModalState>({
    isOpen: false,
    title: '',
    defaultValue: '',
  });
  const [adminRole, setAdminRole] = useState<AdminRole>('teacher');
  const isFullAdmin = adminRole === 'admin';

  const activeEditorRef = useRef<Editor | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeUploadFolderRef = useRef<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const pollingAbortRef = useRef<AbortController | null>(null);

  const dismissNotice = useCallback(() => setNotice(null), []);

  useEffect(() => {
    return () => {
      pollingAbortRef.current?.abort();
    };
  }, []);

  const togglePdfSync = useCallback((val?: boolean) => {
    setPdfSyncEnabled((prev) => {
      const next = typeof val === 'boolean' ? val : !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('alquimia_pdf_sync_enabled', String(next));
      }
      return next;
    });
  }, []);

  const handleSelectCard = useCallback((cardId: string) => {
    setSelectedCardId(cardId);
    setTimeout(() => {
      const el =
        document.getElementById(`card-item-${cardId}`) ||
        document.getElementById(`card-${cardId}`) ||
        cardRefs.current[cardId];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 50);
  }, []);

  useEffect(() => {
    fetch('/api/admin/auth/me', { headers: { 'Cache-Control': 'no-cache' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { user?: { role?: string } } | null) => {
        if (d?.user?.role === 'admin') setAdminRole('admin');
        else if (d?.user?.role === 'teacher') setAdminRole('teacher');
      })
      .catch(() => {});
  }, []);

  const handleLogout = useCallback(async () => {
    const supabaseClient = createBrowserSupabase();
    await fetch('/api/admin/auth/logout', { method: 'POST' }).catch(() => {});
    await supabaseClient.auth.signOut().catch(() => {});
    window.location.href = '/login/profesor';
  }, []);

  const fetchDocuments = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/documents');
      const data = (await res.json()) as AdminApiResponse;
      if (data.documents) {
        setDocuments(data.documents);
      }
    } catch {
      setSaveStatus('error');
    }
  }, []);

  useEffect(() => {
    void fetchDocuments();
  }, [fetchDocuments]);

  const fetchTarjetas = useCallback(
    async (docId: string, docObject?: AdminDocument) => {
      try {
        const res = await fetch(`/api/admin/tarjetas?doc_id=${docId}`);
        const data = (await res.json()) as AdminApiResponse;
        if (data.cards && data.cards.length > 0) {
          setTarjetas(data.cards);
          setSelectedCardId(data.cards[0].id);
        } else {
          const targetDoc = docObject || documents.find((d) => d.id === docId);
          if (targetDoc?.contenido) {
            const parsed = splitIntoBlocks(targetDoc.contenido);
            const formatted: AdminCard[] = parsed.map((p, idx) => ({
              id: `temp-${idx}`,
              documento_id: docId,
              titulo: p.title || `Sección ${idx + 1}`,
              contenido: p.content,
              orden: idx,
            }));
            setTarjetas(formatted);
            if (formatted.length > 0) setSelectedCardId(formatted[0].id);
          } else {
            setTarjetas([]);
          }
        }
      } catch {
        setTarjetas([]);
      }
    },
    [documents]
  );

  const groupedDocs = useMemo(() => {
    const groups: Record<string, AdminDocument[]> = {};
    documents.forEach((doc) => {
      const f = doc.carpeta || 'General';
      if (!groups[f]) groups[f] = [];
      if (!doc.nombre?.toLowerCase().includes('.emptyfolderplaceholder')) {
        groups[f].push(doc);
      }
    });

    Object.keys(groups).forEach((folder) => {
      groups[folder].sort((a, b) =>
        a.nombre.localeCompare(b.nombre, undefined, { numeric: true, sensitivity: 'base' })
      );
    });

    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [documents]);

  const handleSelectDoc = useCallback(
    (doc: AdminDocument) => {
      setTarjetas([]);
      setSelectedCardId(null);
      setActiveEditorState(null);
      activeEditorRef.current = null;
      setSelectedDoc(doc);
      if (doc.carpeta) setSelectedFolder(doc.carpeta);
      void fetchTarjetas(doc.id, doc);
      setNavLevel('temas');
    },
    [fetchTarjetas]
  );

  const postAdminApi = useCallback(
    async (endpoint: AdminApiEndpoint, payload: Record<string, unknown>): Promise<AdminApiResponse> => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as AdminApiResponse;
      if (!res.ok) throw new Error(data.error || `Error en ${endpoint}`);
      return data;
    },
    []
  );

  const renameDoc = useCallback(
    async (id: string, newName: string) => {
      setDocuments((prev) => prev.map((d) => (d.id === id ? { ...d, nombre: newName } : d)));
      setSaveStatus('saving');
      try {
        await postAdminApi('/api/admin/documents', { action: 'rename_document', id, newName });
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } catch {
        setSaveStatus('error');
      }
    },
    [postAdminApi]
  );

  const handleDeleteDoc = useCallback(
    async (id: string) => {
      if (
        !confirm(
          '¿Seguro que deseas eliminar permanentemente esta unidad didáctica y todas sus tarjetas? Esta acción no se puede deshacer.'
        )
      ) {
        return;
      }
      setSaveStatus('saving');
      try {
        const res = await postAdminApi('/api/admin/documents', { action: 'delete_document', id });
        if (selectedDoc?.id === id) {
          setSelectedDoc(null);
          setTarjetas([]);
        }
        await fetchDocuments();
        setSaveStatus('saved');
        const warnings = formatMutationWarnings(res);
        if (warnings.length > 0) {
          setNotice({
            type: 'warning',
            message: `Unidad eliminada con avisos: ${warnings.join(' · ')}`,
          });
        } else {
          setNotice({ type: 'success', message: 'Unidad eliminada correctamente.' });
        }
      } catch {
        setNotice({ type: 'error', message: 'Error eliminando la unidad didáctica.' });
        setSaveStatus('error');
      } finally {
        setTimeout(() => setSaveStatus('idle'), 2000);
      }
    },
    [fetchDocuments, postAdminApi, selectedDoc?.id]
  );

  const handleDeleteAsignatura = useCallback(
    async (folder: string) => {
      if (
        !confirm(
          `¿Estás TOTALMENTE SEGURO de querer borrar la asignatura completa "${folder}"? Esto borrará todas las unidades y tarjetas que contiene para siempre. Esta acción ES DEFINITIVA.`
        )
      ) {
        return;
      }
      setSaveStatus('saving');
      try {
        const res = await postAdminApi('/api/admin/documents', { action: 'delete_asignatura', folder });
        if (selectedDoc && selectedDoc.carpeta === folder) {
          setSelectedDoc(null);
          setTarjetas([]);
        }
        await fetchDocuments();
        setSaveStatus('saved');
        const warnings = formatMutationWarnings(res);
        if (warnings.length > 0) {
          setNotice({
            type: 'warning',
            message: `Asignatura eliminada con avisos: ${warnings.join(' · ')}`,
          });
        } else {
          setNotice({ type: 'success', message: 'Asignatura eliminada correctamente.' });
        }
      } catch {
        setNotice({ type: 'error', message: 'Error eliminando la asignatura.' });
        setSaveStatus('error');
      } finally {
        setTimeout(() => setSaveStatus('idle'), 2000);
      }
    },
    [fetchDocuments, postAdminApi, selectedDoc]
  );

  const triggerUpload = useCallback((folderName: string | null = null) => {
    activeUploadFolderRef.current = folderName;
    fileInputRef.current?.click();
  }, []);

  const openPrompt = useCallback((title: string, defaultValue = ''): Promise<string | null> => {
    return new Promise((resolve) => {
      setPromptModal({
        isOpen: true,
        title,
        defaultValue,
        onConfirm: (val: string) => {
          setPromptModal({ isOpen: false });
          resolve(val);
        },
        onCancel: () => {
          setPromptModal({ isOpen: false });
          resolve(null);
        },
      });
    });
  }, []);

  const handleCreateAsignatura = useCallback(async () => {
    const name = await openPrompt('Nombre de la nueva Asignatura:');
    if (!name) return;
    setSaveStatus('saving');
    try {
      const res = await fetch('/api/admin/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create_asignatura', name }),
      });
      const data = (await res.json()) as AdminApiResponse;
      if (!res.ok) throw new Error(data.error || 'Error creando asignatura');
      await fetchDocuments();
      setSaveStatus('saved');
    } catch {
      setSaveStatus('error');
    } finally {
      setTimeout(() => setSaveStatus('idle'), 2000);
    }
  }, [fetchDocuments, openPrompt]);

  const runAsyncPdfStructureJob = useCallback(
    async (s3Key: string, documentoId: string, asignatura: string, label: string) => {
      pollingAbortRef.current?.abort();
      const abortController = new AbortController();
      pollingAbortRef.current = abortController;
      const { signal } = abortController;

      setIsProcessing(true);
      setActiveJob({ jobId: '', status: 'pending', label });
      try {
        const jobRes = await fetch('/api/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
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
        const jobData = (await jobRes.json()) as { jobId?: string; status?: string; error?: string };
        if (!jobRes.ok) throw new Error(jobData.error || 'No se pudo iniciar el procesado');

        const jobId = jobData.jobId ?? '';
        setActiveJob({ jobId, status: jobData.status || 'pending', label });

        for (let attempt = 0; attempt < 120; attempt++) {
          if (signal.aborted) return;
          await new Promise((r) => setTimeout(r, 1500));
          if (signal.aborted) return;
          const pollRes = await fetch(`/api/jobs/${jobId}`, { signal });
          if (!pollRes.ok) continue;
          const pollData = (await pollRes.json()) as {
            job?: { status?: string; error_message?: string };
          };
          const status = pollData?.job?.status || 'processing';
          setActiveJob({ jobId, status, label });

          if (status === 'completed') {
            await fetchTarjetas(documentoId);
            await fetchDocuments();
            setSaveStatus('saved');
            setNotice({ type: 'success', message: `Documento "${label}" estructurado correctamente.` });
            setTimeout(() => setActiveJob(null), 3500);
            return;
          }
          if (status === 'failed') {
            throw new Error(pollData?.job?.error_message || 'El procesado del PDF falló');
          }
        }
        throw new Error('Tiempo de espera agotado consultando el procesado');
      } catch (err: unknown) {
        if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        setActiveJob({ jobId: '', status: 'failed', label: `${label}: ${getErrorMessage(err)}` });
        setNotice({ type: 'error', message: `No se pudo estructurar "${label}".` });
        setSaveStatus('error');
      } finally {
        if (pollingAbortRef.current === abortController) {
          setIsProcessing(false);
        }
      }
    },
    [fetchDocuments, fetchTarjetas]
  );

  const handleFileUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.type !== 'application/pdf') {
        setNotice({ type: 'warning', message: 'Por favor, selecciona un archivo PDF válido.' });
        return;
      }

      const preselectedValue = activeUploadFolderRef.current;
      const asignatura = preselectedValue || (await openPrompt('¿A qué Asignatura pertenece este PDF?', 'Nueva Asignatura'));
      if (!asignatura) return;

      setIsUploading(true);
      setSaveStatus('saving');
      setNotice(null);

      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('asignatura', asignatura.trim());

        const res = await fetch('/api/admin/upload', {
          method: 'POST',
          body: formData,
        });

        if (res.status === 409) {
          const parsedError = await parseApiError(res.clone());
          const conflictBody = (await res.json().catch(() => null)) as {
            existingDocument?: AdminDocument;
          } | null;
          const existingDoc = conflictBody?.existingDocument;
          setNotice({
            type: 'warning',
            message: formatApiErrorForDisplay(parsedError),
            ...(existingDoc
              ? {
                  actionLabel: 'Abrir existente',
                  onAction: () => {
                    handleSelectDoc(existingDoc);
                    setNotice(null);
                  },
                }
              : {}),
          });
          setSaveStatus('idle');
          return;
        }

        if (!res.ok) {
          const parsedError = await parseApiError(res);
          throw new Error(formatApiErrorForDisplay(parsedError));
        }

        const data = (await res.json()) as AdminApiResponse;

        await fetchDocuments();
        if (data.document) {
          setSelectedDoc(data.document);
          setSelectedFolder(data.document.carpeta ?? null);
          setNavLevel('temas');
        }

        if (data.s3Key && data.document?.id) {
          void runAsyncPdfStructureJob(data.s3Key, data.document.id, asignatura.trim(), file.name);
        }
        setSaveStatus('saved');
      } catch (err: unknown) {
        setNotice({ type: 'error', message: getErrorMessage(err) || 'Error al subir el PDF.' });
        setSaveStatus('error');
      } finally {
        setIsUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setTimeout(() => setSaveStatus('idle'), 3000);
      }
    },
    [fetchDocuments, handleSelectDoc, openPrompt, runAsyncPdfStructureJob]
  );

  const handlePublishDocument = useCallback(async () => {
    if (!selectedDoc) return;
    setIsPublishing(true);
    try {
      const res = await postAdminApi('/api/admin/documents', {
        action: 'publish_document',
        id: selectedDoc.id,
      });
      setSelectedDoc((prev) => (prev ? { ...prev, estado: 'publicado' } : prev));
      setDocuments((prev) =>
        prev.map((d) => (d.id === selectedDoc.id ? { ...d, estado: 'publicado' } : d))
      );
      setTarjetas((prev) => prev.map((t) => ({ ...t, needs_review: false })));
      setSaveStatus('saved');
      setNotice(
        res.qdrantIndexed
          ? {
              type: 'success',
              message: `Unidad publicada e incorporada al buscador (${res.indexedCount} tarjetas).`,
            }
          : {
              type: 'warning',
              message: `Unidad publicada. Aviso de sincronización del buscador: ${
                res.qdrantWarning || 'no se pudo confirmar la actualización del buscador.'
              }`,
            }
      );
    } catch (err: unknown) {
      setNotice({ type: 'error', message: 'Error al publicar la unidad: ' + getErrorMessage(err) });
      setSaveStatus('error');
    } finally {
      setIsPublishing(false);
    }
  }, [postAdminApi, selectedDoc]);

  const handleUnpublishDocument = useCallback(async () => {
    if (!selectedDoc) return;
    if (
      !confirm(
        '¿Deseas devolver esta unidad a estado borrador? Dejará de ser visible para alumnos y en el asistente.'
      )
    ) {
      return;
    }
    setIsPublishing(true);
    try {
      const res = await postAdminApi('/api/admin/documents', {
        action: 'unpublish_document',
        id: selectedDoc.id,
      });
      setSelectedDoc((prev) => (prev ? { ...prev, estado: 'borrador' } : prev));
      setDocuments((prev) =>
        prev.map((d) => (d.id === selectedDoc.id ? { ...d, estado: 'borrador' } : d))
      );
      setSaveStatus('saved');
      const warnings = formatMutationWarnings(res);
      if (warnings.length > 0) {
        setNotice({
          type: 'warning',
          message: `Unidad devuelta a borrador con avisos: ${warnings.join(' · ')}`,
        });
      } else {
        setNotice({
          type: 'success',
          message: 'Unidad devuelta a borrador y retirada del buscador del curso.',
        });
      }
    } catch (err: unknown) {
      setNotice({ type: 'error', message: 'Error al despublicar la unidad: ' + getErrorMessage(err) });
      setSaveStatus('error');
    } finally {
      setIsPublishing(false);
    }
  }, [postAdminApi, selectedDoc]);

  const handleAutoStructure = useCallback(async () => {
    if (!selectedDoc) return;
    if (
      tarjetas.length > 0 &&
      !confirm(
        'Atención: La IA re-estructurará todo el documento y reemplazará las tarjetas actuales. ¿Deseas continuar?'
      )
    ) {
      return;
    }

    setIsProcessing(true);
    setToolsMenuOpen(false);
    try {
      if (selectedDoc.url && selectedDoc.url.startsWith('s3://')) {
        const s3Key = selectedDoc.url.replace(/^s3:\/\/[^/]+\//, '');
        await runAsyncPdfStructureJob(
          s3Key,
          selectedDoc.id,
          selectedDoc.carpeta || 'general',
          selectedDoc.nombre
        );
        return;
      }

      const res = await fetch('/api/admin/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'structure',
          doc_id: selectedDoc.id,
          pdf_url: selectedDoc.url,
        }),
      });

      const data = (await res.json()) as AdminApiResponse;
      if (!res.ok) throw new Error(data.error || 'Error al auto-estructurar');

      await fetchTarjetas(selectedDoc.id);
      await fetchDocuments();

      setSaveStatus('saved');
      setNotice({
        type: 'success',
        message: `Documento estructurado con éxito (${data.total || data.cards?.length || 0} tarjetas).`,
      });
    } catch (err: unknown) {
      setNotice({ type: 'error', message: 'Error al estructurar el documento: ' + getErrorMessage(err) });
    } finally {
      setIsProcessing(false);
    }
  }, [fetchDocuments, fetchTarjetas, runAsyncPdfStructureJob, selectedDoc, tarjetas.length]);

  const handleStartResizing = useCallback(
    (mode: Exclude<ResizingMode, null>, e: React.MouseEvent | React.PointerEvent) => {
      if (typeof window !== 'undefined' && window.innerWidth < 768) return;
      e.preventDefault();
      setResizingMode(mode);
    },
    []
  );

  useEffect(() => {
    if (!resizingMode) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (resizingMode === 'pdf') {
        const containerWidth = window.innerWidth;
        const newWidth = ((containerWidth - e.clientX) / containerWidth) * 100;
        if (newWidth > 15 && newWidth < 80) setPdfWidth(newWidth);
      } else if (resizingMode === 'nav') {
        const newWidth = e.clientX;
        if (newWidth > 250 && newWidth < 800) setNavWidth(newWidth);
      }
    };

    const handlePointerUp = () => setResizingMode(null);

    document.addEventListener('pointermove', handlePointerMove);
    document.addEventListener('pointerup', handlePointerUp);
    return () => {
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerup', handlePointerUp);
    };
  }, [resizingMode]);

  return {
    documents,
    selectedDoc,
    tarjetas,
    setTarjetas,
    sidebarOpen,
    setSidebarOpen,
    selectedCardId,
    setSelectedCardId,
    handleSelectCard,
    previewModes,
    setPreviewModes,
    activeEditorState,
    setActiveEditorState,
    activeEditorRef,
    fileInputRef,
    cardRefs,
    saveStatus,
    setSaveStatus,
    isProcessing,
    setIsProcessing,
    isPublishing,
    activeJob,
    setActiveJob,
    toolsMenuOpen,
    setToolsMenuOpen,
    showPdf,
    setShowPdf,
    pdfSyncEnabled,
    togglePdfSync,
    isDatasetModalOpen,
    setIsDatasetModalOpen,
    pdfWidth,
    navWidth,
    resizingMode,
    handleStartResizing,
    navLevel,
    setNavLevel,
    selectedFolder,
    setSelectedFolder,
    isUploading,
    notice,
    dismissNotice,
    promptModal,
    isFullAdmin,
    groupedDocs,
    handleLogout,
    handleSelectDoc,
    postAdminApi,
    renameDoc,
    handleDeleteDoc,
    handleDeleteAsignatura,
    triggerUpload,
    handleCreateAsignatura,
    handleFileUpload,
    handlePublishDocument,
    handleUnpublishDocument,
    handleAutoStructure,
  };
}

'use client';

import { useState, useRef, useCallback } from 'react';
import { normalizeCardContent } from '@/lib/domain/codeFormatter';
import { getErrorMessage } from '@/lib/shared/errors';
import type { AdminCard, AdminDocument, PostAdminApiFn, SaveStatus } from '../types';

interface UseCardActionsParams {
  selectedDoc: AdminDocument | null;
  tarjetas: AdminCard[];
  setTarjetas: React.Dispatch<React.SetStateAction<AdminCard[]>>;
  setSelectedCardId: React.Dispatch<React.SetStateAction<string | null>>;
  setSaveStatus: React.Dispatch<React.SetStateAction<SaveStatus>>;
  setIsProcessing: React.Dispatch<React.SetStateAction<boolean>>;
  postAdminApi: PostAdminApiFn;
}

export function useCardActions({
  selectedDoc,
  tarjetas,
  setTarjetas,
  setSelectedCardId,
  setSaveStatus,
  setIsProcessing,
  postAdminApi,
}: UseCardActionsParams) {
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(new Set());
  const [collapsedCards, setCollapsedCards] = useState<Set<string>>(new Set());
  const autosaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const updateLocalTarjeta = useCallback(
    (id: string, fields: Partial<AdminCard>) => {
      setTarjetas((prev) => prev.map((t) => (t.id === id ? { ...t, ...fields } : t)));
      setSaveStatus('saving');

      if (autosaveTimers.current[id]) clearTimeout(autosaveTimers.current[id]);
      autosaveTimers.current[id] = setTimeout(async () => {
        try {
          const updateData: Partial<Pick<AdminCard, 'titulo' | 'contenido' | 'needs_review'>> = {};
          if (fields.titulo !== undefined) updateData.titulo = fields.titulo;
          if (fields.contenido !== undefined) updateData.contenido = fields.contenido;
          if (fields.needs_review !== undefined) updateData.needs_review = fields.needs_review;

          await postAdminApi('/api/admin/tarjetas', {
            action: 'update_card',
            id,
            fields: updateData,
          });
          setSaveStatus('saved');
          setTimeout(() => setSaveStatus('idle'), 2000);
        } catch {
          setSaveStatus('error');
        }
      }, 1500);
    },
    [postAdminApi, setSaveStatus, setTarjetas]
  );

  const handleManualSave = useCallback(async () => {
    if (!selectedDoc || tarjetas.length === 0) return;
    setSaveStatus('saving');
    try {
      const updates = tarjetas.map((t, idx) => ({
        id: t.id,
        documento_id: selectedDoc.id,
        titulo: t.titulo,
        contenido: t.contenido,
        orden: idx,
      }));
      await postAdminApi('/api/admin/tarjetas', {
        action: 'upsert_cards',
        documento_id: selectedDoc.id,
        cards: updates,
      });
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 3000);
    } catch {
      setSaveStatus('error');
    }
  }, [postAdminApi, selectedDoc, setSaveStatus, tarjetas]);

  const persistCardOrder = useCallback(
    async (newTs: AdminCard[]) => {
      if (!selectedDoc) return;
      setSaveStatus('saving');
      try {
        const ups = newTs.map((t, i) => ({
          id: t.id,
          orden: i,
          documento_id: selectedDoc.id,
          titulo: t.titulo,
          contenido: t.contenido,
        }));
        await postAdminApi('/api/admin/tarjetas', {
          action: 'upsert_cards',
          documento_id: selectedDoc.id,
          cards: ups,
        });
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } catch {
        setSaveStatus('error');
      }
    },
    [postAdminApi, selectedDoc, setSaveStatus]
  );

  const handleAddCard = useCallback(async () => {
    if (!selectedDoc) return;
    const newCard: AdminCard & { created_at: string } = {
      id: crypto.randomUUID(),
      documento_id: selectedDoc.id,
      titulo: 'Nuevo Tema',
      contenido: '',
      orden: tarjetas.length,
      created_at: new Date().toISOString(),
    };
    setTarjetas((prev) => [...prev, newCard]);
    setSelectedCardId(newCard.id);
    setSaveStatus('saving');
    try {
      await postAdminApi('/api/admin/tarjetas', { action: 'add_card', card: newCard });
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 2000);
    } catch {
      setSaveStatus('error');
    }
  }, [postAdminApi, selectedDoc, setSaveStatus, setSelectedCardId, setTarjetas, tarjetas.length]);

  const handleDeleteCard = useCallback(
    async (id: string) => {
      if (!confirm('¿Seguro que quieres eliminar esta tarjeta?')) return;
      setTarjetas((prev) => prev.filter((t) => t.id !== id));
      setSaveStatus('saving');
      try {
        await postAdminApi('/api/admin/tarjetas', { action: 'delete_card', id });
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } catch {
        setSaveStatus('error');
      }
    },
    [postAdminApi, setSaveStatus, setTarjetas]
  );

  const applyCardRefinementLocal = useCallback(
    (id: string, fields: Partial<AdminCard>) => {
      if (autosaveTimers.current[id]) {
        clearTimeout(autosaveTimers.current[id]);
        delete autosaveTimers.current[id];
      }
      setTarjetas((prev) => prev.map((t) => (t.id === id ? { ...t, ...fields } : t)));
      setSaveStatus('unsaved');
    },
    [setSaveStatus, setTarjetas]
  );

  const handlePerfectCardWithIA = useCallback(
    async (id: string) => {
      const tarjeta = tarjetas.find((t) => t.id === id);
      if (!tarjeta || !tarjeta.contenido) return;

      setIsProcessing(true);
      try {
        const improvedText = normalizeCardContent(tarjeta.contenido);
        if (!improvedText) throw new Error('No se pudo procesar el contenido de la tarjeta');

        applyCardRefinementLocal(id, { contenido: improvedText });
      } catch (err: unknown) {
        alert('Error al perfeccionar: ' + getErrorMessage(err));
      } finally {
        setIsProcessing(false);
      }
    },
    [applyCardRefinementLocal, setIsProcessing, tarjetas]
  );

  const toggleCardSelection = useCallback((id: string) => {
    setSelectedBulkIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedBulkIds((prev) =>
      prev.size === tarjetas.length ? new Set() : new Set(tarjetas.map((t) => t.id))
    );
  }, [tarjetas]);

  const handleDeleteBulk = useCallback(async () => {
    if (selectedBulkIds.size === 0) return;
    if (!confirm(`¿Estás seguro de eliminar las ${selectedBulkIds.size} tarjetas seleccionadas?`)) {
      return;
    }

    setSaveStatus('saving');
    try {
      const idsToDelete = Array.from(selectedBulkIds);
      await postAdminApi('/api/admin/tarjetas', { action: 'bulk_delete', ids: idsToDelete });
      setTarjetas((prev) => prev.filter((t) => !selectedBulkIds.has(t.id)));
      setSelectedBulkIds(new Set());
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 2000);
    } catch {
      setSaveStatus('error');
    }
  }, [postAdminApi, selectedBulkIds, setSaveStatus, setTarjetas]);

  const handleVerifyBulk = useCallback(async () => {
    const targetIds =
      selectedBulkIds.size > 0
        ? Array.from(selectedBulkIds)
        : tarjetas.filter((t) => t.needs_review).map((t) => t.id);
    if (targetIds.length === 0) return;

    setSaveStatus('saving');
    try {
      await postAdminApi('/api/admin/tarjetas', {
        action: 'bulk_verify',
        ids: targetIds,
        needs_review: false,
      });
      const idSet = new Set(targetIds);
      setTarjetas((prev) => prev.map((t) => (idSet.has(t.id) ? { ...t, needs_review: false } : t)));
      setSelectedBulkIds(new Set());
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 2000);
    } catch {
      setSaveStatus('error');
    }
  }, [postAdminApi, selectedBulkIds, setSaveStatus, setTarjetas, tarjetas]);

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedCards((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleCollapseAll = useCallback(() => {
    setCollapsedCards((prev) =>
      prev.size === tarjetas.length ? new Set() : new Set(tarjetas.map((t) => t.id))
    );
  }, [tarjetas]);

  return {
    selectedBulkIds,
    collapsedCards,
    updateLocalTarjeta,
    handleManualSave,
    persistCardOrder,
    handleAddCard,
    handleDeleteCard,
    applyCardRefinementLocal,
    handlePerfectCardWithIA,
    toggleCardSelection,
    toggleSelectAll,
    handleDeleteBulk,
    handleVerifyBulk,
    toggleCollapse,
    handleToggleCollapseAll,
  };
}

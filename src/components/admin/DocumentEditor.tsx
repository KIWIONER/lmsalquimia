'use client';

import React, { useState } from 'react';
import { KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import AdminProtectedRoute from './AdminProtectedRoute';
import AccessRequestsPanel from './AccessRequestsPanel';
import DatasetViewerModal from './DatasetViewerModal';
import { useDocumentEditor } from './editor/hooks/useDocumentEditor';
import { useCardActions } from './editor/hooks/useCardActions';
import { DocumentEditorToolbar } from './editor/components/DocumentEditorToolbar';
import { DocumentListSidebar } from './editor/components/DocumentListSidebar';
import { CardPreviewPane } from './editor/components/CardPreviewPane';
import { PromptModal } from './editor/components/PromptModal';

const EDITOR_STYLES = `
  .custom-scrollbar::-webkit-scrollbar { width: 5px; }
  .custom-scrollbar::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }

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
`;

const DocumentEditor = () => {
  const editor = useDocumentEditor();
  const [activeView, setActiveView] = useState<'editor' | 'requests'>('editor');
  const actions = useCardActions({
    selectedDoc: editor.selectedDoc,
    tarjetas: editor.tarjetas,
    setTarjetas: editor.setTarjetas,
    setSelectedCardId: editor.setSelectedCardId,
    setSaveStatus: editor.setSaveStatus,
    setIsProcessing: editor.setIsProcessing,
    postAdminApi: editor.postAdminApi,
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  return (
    <AdminProtectedRoute>
      <div className="flex flex-col h-full w-full bg-[#fcfcfc] overflow-hidden text-slate-900 font-sans">
        <DocumentEditorToolbar
          saveStatus={editor.saveStatus}
          isFullAdmin={editor.isFullAdmin}
          activeView={editor.isFullAdmin ? activeView : 'editor'}
          onChangeView={setActiveView}
          toolsMenuOpen={editor.toolsMenuOpen}
          setToolsMenuOpen={editor.setToolsMenuOpen}
          activeEditorRef={editor.activeEditorRef}
          activeEditorState={editor.activeEditorState}
          tarjetas={editor.tarjetas}
          setTarjetas={editor.setTarjetas}
          onAddCard={actions.handleAddCard}
          onAutoStructure={editor.handleAutoStructure}
          onManualSave={actions.handleManualSave}
          onOpenDatasets={() => editor.setIsDatasetModalOpen(true)}
          onLogout={editor.handleLogout}
        />

        {editor.isFullAdmin && activeView === 'requests' ? (
          <AccessRequestsPanel />
        ) : (
        <div className="flex flex-1 overflow-hidden">
          <DocumentListSidebar
            sidebarOpen={editor.sidebarOpen}
            navWidth={editor.navWidth}
            isFullAdmin={editor.isFullAdmin}
            isUploading={editor.isUploading}
            fileInputRef={editor.fileInputRef}
            navLevel={editor.navLevel}
            setNavLevel={editor.setNavLevel}
            groupedDocs={editor.groupedDocs}
            selectedFolder={editor.selectedFolder}
            setSelectedFolder={editor.setSelectedFolder}
            selectedDoc={editor.selectedDoc}
            tarjetas={editor.tarjetas}
            setTarjetas={editor.setTarjetas}
            selectedCardId={editor.selectedCardId}
            selectedBulkIds={actions.selectedBulkIds}
            sensors={sensors}
            onCreateAsignatura={editor.handleCreateAsignatura}
            onTriggerUpload={editor.triggerUpload}
            onFileUpload={editor.handleFileUpload}
            onDeleteAsignatura={editor.handleDeleteAsignatura}
            onSelectDoc={editor.handleSelectDoc}
            onRenameDoc={editor.renameDoc}
            onDeleteDoc={editor.handleDeleteDoc}
            onToggleSelectAll={actions.toggleSelectAll}
            onVerifyBulk={actions.handleVerifyBulk}
            onDeleteBulk={actions.handleDeleteBulk}
            onToggleCardSelection={actions.toggleCardSelection}
            onDeleteCard={actions.handleDeleteCard}
            onSelectCard={editor.handleSelectCard}
            onPersistCardOrder={actions.persistCardOrder}
          />

          {editor.sidebarOpen && (
            <div
              onMouseDown={(e) => editor.handleStartResizing('nav', e)}
              className="w-[6px] h-full cursor-col-resize hover:bg-medical-green-400 bg-slate-100 transition-colors z-[60] active:bg-medical-green-600 shrink-0 relative flex items-center justify-center"
            >
              <div className="w-[1px] h-10 bg-slate-300 rounded-full"></div>
            </div>
          )}

          <CardPreviewPane
            sidebarOpen={editor.sidebarOpen}
            setSidebarOpen={editor.setSidebarOpen}
            setNavLevel={editor.setNavLevel}
            selectedFolder={editor.selectedFolder}
            selectedDoc={editor.selectedDoc}
            tarjetas={editor.tarjetas}
            setTarjetas={editor.setTarjetas}
            selectedCardId={editor.selectedCardId}
            setSelectedCardId={editor.setSelectedCardId}
            selectedBulkIds={actions.selectedBulkIds}
            isPublishing={editor.isPublishing}
            isProcessing={editor.isProcessing}
            activeJob={editor.activeJob}
            setActiveJob={editor.setActiveJob}
            pdfSyncEnabled={editor.pdfSyncEnabled}
            togglePdfSync={editor.togglePdfSync}
            showPdf={editor.showPdf}
            setShowPdf={editor.setShowPdf}
            pdfWidth={editor.pdfWidth}
            resizingMode={editor.resizingMode}
            onStartResizing={editor.handleStartResizing}
            collapsedCards={actions.collapsedCards}
            toggleCollapse={actions.toggleCollapse}
            onToggleCollapseAll={actions.handleToggleCollapseAll}
            previewModes={editor.previewModes}
            setPreviewModes={editor.setPreviewModes}
            activeEditorRef={editor.activeEditorRef}
            setActiveEditorState={editor.setActiveEditorState}
            cardRefs={editor.cardRefs}
            sensors={sensors}
            onVerifyBulk={actions.handleVerifyBulk}
            onPublishDocument={editor.handlePublishDocument}
            onUnpublishDocument={editor.handleUnpublishDocument}
            onSelectCard={editor.handleSelectCard}
            onUpdateLocalTarjeta={actions.updateLocalTarjeta}
            onDeleteCard={actions.handleDeleteCard}
            onPerfectCardWithIA={actions.handlePerfectCardWithIA}
            onPersistCardOrder={actions.persistCardOrder}
          />
        </div>
        )}

        <style dangerouslySetInnerHTML={{ __html: EDITOR_STYLES }} />

        <PromptModal promptModal={editor.promptModal} />

        <DatasetViewerModal
          isOpen={editor.isDatasetModalOpen}
          onClose={() => editor.setIsDatasetModalOpen(false)}
          asignatura="alimentacion-equilibrada"
          unit="UD1"
        />
      </div>
    </AdminProtectedRoute>
  );
};

export default DocumentEditor;

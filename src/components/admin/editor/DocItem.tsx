'use client';

import React, { useState } from 'react';
import { extractOcrBadgeInfo, formatOcrBadgeTooltip } from '@/lib/domain/ocrQuality';
import type { AdminDocument } from './types';

export interface DocItemProps {
  doc: AdminDocument;
  isSelected: boolean;
  onSelect: (doc: AdminDocument) => void;
  onRename: (id: string, newName: string) => void;
  onDelete: (id: string) => void;
}

export const DocItem: React.FC<DocItemProps> = ({
  doc,
  isSelected,
  onSelect,
  onRename,
  onDelete,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [tempName, setTempName] = useState(doc.nombre);
  const cardCount = doc.tarjetas?.length || 0;

  const handleSave = () => {
    onRename(doc.id, tempName);
    setIsEditing(false);
  };

  return (
    <div className="mb-1.5 flex items-center group/doc mr-2">
      <div
        className={`flex-1 flex items-center gap-3 py-2.5 px-4 rounded-xl border transition-all ${
          isSelected
            ? 'bg-white border-medical-green-500 shadow-md ring-2 ring-medical-green-50'
            : 'border-transparent text-slate-400 hover:bg-white hover:border-slate-100 hover:shadow-sm'
        }`}
      >
        {/* INDICADOR DE ESTADO (PUNTO) */}
        <div
          className={`w-2 h-2 rounded-full shrink-0 ${
            cardCount > 0
              ? 'bg-medical-green-500 shadow-[0_0_8px_rgba(34,197,94,0.4)]'
              : 'bg-slate-200 shadow-inner'
          }`}
        />

        {isEditing ? (
          <input
            autoFocus
            value={tempName}
            onChange={(e) => setTempName(e.target.value)}
            onBlur={handleSave}
            onKeyDown={(e) => e.key === 'Enter' && handleSave()}
            className="bg-transparent border-none text-slate-900 font-bold text-[11px] uppercase tracking-wider focus:outline-none w-full"
          />
        ) : (
          <div className="flex-1 flex items-center justify-between gap-2 overflow-hidden">
            <div className="flex flex-col min-w-0" onClick={() => onSelect(doc)}>
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-black text-[11px] uppercase tracking-wider cursor-pointer text-left break-words leading-tight text-slate-700 truncate">
                  {doc.nombre}
                </span>
                {doc.estado === 'borrador' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[7px] font-black uppercase tracking-wider shrink-0">
                    Borrador
                  </span>
                )}
                {(() => {
                  const ocr = extractOcrBadgeInfo(doc);
                  if (!ocr.needsReview) return null;
                  const tooltip = formatOcrBadgeTooltip(ocr);
                  return (
                    <span
                      role="note"
                      title={tooltip}
                      aria-label={`Revisar OCR. ${tooltip}`}
                      className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[7px] font-black uppercase tracking-wider shrink-0"
                    >
                      Revisar OCR
                    </span>
                  );
                })()}
              </div>
              <span
                className={`text-[8px] font-bold uppercase tracking-widest mt-0.5 ${
                  cardCount > 0 ? 'text-medical-green-600' : 'text-slate-300'
                }`}
              >
                {cardCount > 0 ? `${cardCount} temas listos` : 'Vacío (IA)'}
              </span>
            </div>
            <div className="flex items-center gap-1 opacity-0 group-hover/doc:opacity-100 transition-all shrink-0">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setIsEditing(true);
                }}
                className="p-1 hover:text-medical-green-600 transition-all"
                title="Renombrar Unidad"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-3 w-3"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2.5"
                    d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                  />
                </svg>
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(doc.id);
                }}
                className="p-1 hover:text-red-500 transition-all"
                title="Eliminar Unidad"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2.5"
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

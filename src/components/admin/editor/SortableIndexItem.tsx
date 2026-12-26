'use client';

import React from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

export interface SortableIndexItemProps {
  id: string;
  index: number;
  titulo: string;
  needsReview?: boolean;
  onSelect: () => void;
  isActive: boolean;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onDelete: (id: string) => void;
}

export const SortableIndexItem: React.FC<SortableIndexItemProps> = ({
  id,
  index,
  titulo,
  needsReview,
  onSelect,
  isActive,
  isSelected,
  onToggleSelect,
  onDelete,
}) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : 1,
    position: 'relative',
    zIndex: 10,
  };

  return (
    <div ref={setNodeRef} style={style} className="mb-2 relative group/item">
      {/* CHECKBOX SELECTION */}
      <div className="absolute -left-9 top-1/2 -translate-y-1/2 flex items-center gap-2">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(id);
          }}
          className={`w-5 h-5 rounded-md border-2 transition-all flex items-center justify-center ${
            isSelected
              ? 'bg-medical-green-500 border-medical-green-500 text-white shadow-sm'
              : 'bg-white border-slate-200 hover:border-slate-400'
          }`}
        >
          {isSelected && (
            <svg
              className="h-3 w-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="4"
            >
              <path d="M5 13l4 4L19 7" />
            </svg>
          )}
        </button>
      </div>

      <div
        role="button"
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
          }
        }}
        className={`w-full text-left py-2.5 px-4 rounded-xl flex items-start gap-3 transition-all border-2 cursor-pointer ${
          isActive
            ? 'bg-medical-green-500 text-white border-medical-green-500 shadow-lg'
            : needsReview
              ? 'bg-orange-50/40 border-orange-200/80 text-slate-700 hover:border-orange-300 hover:shadow-sm'
              : 'bg-white border-slate-50 text-slate-500 hover:border-slate-200 hover:shadow-sm'
        }`}
      >
        <span
          className={`flex-shrink-0 text-[10px] font-black w-6 h-6 rounded-lg flex items-center justify-center border mt-0.5 ${
            isActive
              ? 'bg-medical-green-600 border-medical-green-400'
              : 'bg-slate-50 border-slate-100'
          }`}
        >
          {index + 1}
        </span>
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
        <span className="text-[13px] font-bold leading-tight whitespace-normal break-words flex-1 tracking-tight">
          {titulo || 'Sin título'}
        </span>
        <div className="flex items-center gap-1 flex-shrink-0">
          {/* QUICK DELETE (ROJO) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (confirm('¿Borrar esta tarjeta?')) onDelete(id);
            }}
            className={`opacity-0 group-hover/item:opacity-100 p-1 rounded-lg transition-all ${
              isActive
                ? 'text-white/80 hover:text-white hover:bg-white/15'
                : 'text-red-400 hover:text-red-600 hover:bg-red-50'
            }`}
            title="Eliminar tarjeta"
          >
            <svg
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
          <div
            {...attributes}
            {...listeners}
            className={`p-1 cursor-grab active:cursor-grabbing transition-colors ${
              isActive
                ? 'text-medical-green-200 hover:text-white'
                : 'text-slate-300 hover:text-slate-500'
            }`}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.5"
                d="M4 8h16M4 16h16"
              />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
};

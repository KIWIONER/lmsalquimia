'use client';

import React from 'react';
import { Focus, Search, ZoomIn, ZoomOut } from 'lucide-react';
import type { GlobalHighlight } from './pdfTextUtils';

export interface PdfToolbarProps {
  enableHighlight?: boolean;
  onToggleHighlight?: (enabled: boolean) => void;
  globalHighlight: GlobalHighlight | null;
  onCenterOnHighlight: () => void;
  showSearchInput: boolean;
  setShowSearchInput: (show: boolean) => void;
  manualSearch: string;
  setManualSearch: (value: string) => void;
  scale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitWidth: () => void;
}

export const PdfToolbar: React.FC<PdfToolbarProps> = ({
  enableHighlight,
  onToggleHighlight,
  globalHighlight,
  onCenterOnHighlight,
  showSearchInput,
  setShowSearchInput,
  manualSearch,
  setManualSearch,
  scale,
  onZoomIn,
  onZoomOut,
  onFitWidth,
}) => {
  return (
    <div className="flex items-center justify-between px-3 py-2 bg-slate-950/90 border-b border-slate-800 text-xs shrink-0 z-30 flex-wrap gap-2">
      <div className="flex items-center gap-1.5">
        {onToggleHighlight && (
          <button
            onClick={() => onToggleHighlight(!enableHighlight)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-bold border transition-all ${
              enableHighlight
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30 shadow-sm'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700 hover:text-slate-200'
            }`}
            title={
              enableHighlight
                ? 'Desactivar resaltador sincronizado'
                : 'Activar resaltador sincronizado'
            }
          >
            <div
              className={`w-2 h-2 rounded-full ${
                enableHighlight
                  ? 'bg-emerald-400 shadow-[0_0_6px_#10b981]'
                  : 'bg-slate-500'
              }`}
            />
            <span>{enableHighlight ? 'Sincronizado: ON' : 'Sincronizado: OFF'}</span>
          </button>
        )}
        {globalHighlight && enableHighlight && (
          <button
            onClick={onCenterOnHighlight}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black shadow-md shadow-emerald-500/20 transition-all transform active:scale-95 animate-pulse"
            title="Desplazarse directamente al bloque verde de la tarjeta"
          >
            <Focus size={14} className="stroke-[2.5]" />
            <span className="text-[11px] uppercase tracking-wider">
              {globalHighlight.startPage === globalHighlight.endPage
                ? `Pág. ${globalHighlight.startPage}`
                : `Págs. ${globalHighlight.startPage} - ${globalHighlight.endPage}`}
            </span>
          </button>
        )}
      </div>

      {/* Búsqueda manual dentro del documento */}
      <div className="flex items-center gap-1">
        {showSearchInput ? (
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-xl px-2 py-1">
            <input
              type="text"
              value={manualSearch}
              onChange={(e) => setManualSearch(e.target.value)}
              placeholder="Buscar en PDF..."
              className="bg-transparent text-xs text-white placeholder-slate-500 outline-none w-28 sm:w-36"
              autoFocus
            />
            {manualSearch && (
              <button
                onClick={() => setManualSearch('')}
                className="text-slate-400 hover:text-white text-xs"
              >
                ×
              </button>
            )}
            <button
              onClick={() => setShowSearchInput(false)}
              className="text-slate-400 hover:text-white"
            >
              <Search size={12} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => setShowSearchInput(true)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="Buscar texto en el documento"
          >
            <Search size={15} />
          </button>
        )}

        {/* Controles de Zoom */}
        <div className="flex items-center gap-0.5 bg-slate-900 p-0.5 rounded-xl border border-slate-800">
          <button
            onClick={onZoomOut}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40"
            title="Alejar (-)"
          >
            <ZoomOut size={15} />
          </button>
          <span className="text-[11px] font-mono font-bold px-1 text-slate-300 min-w-[38px] text-center">
            {Math.round(scale * 100)}%
          </span>
          <button
            onClick={onZoomIn}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40"
            title="Acercar (+)"
          >
            <ZoomIn size={15} />
          </button>
          <button
            onClick={onFitWidth}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 text-[10px] font-bold px-1.5"
            title="Ajustar al ancho"
          >
            Ajustar
          </button>
        </div>
      </div>
    </div>
  );
};

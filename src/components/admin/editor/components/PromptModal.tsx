'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import type { PromptModalState } from '../types';

interface PromptModalProps {
  promptModal: PromptModalState;
}

export function PromptModal({ promptModal }: PromptModalProps) {
  if (!promptModal.isOpen || typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
        <div className="p-6 border-b border-slate-100 flex items-center gap-4 bg-slate-50/50">
          <div className="w-10 h-10 rounded-xl bg-medical-green-50 text-medical-green-600 flex items-center justify-center shrink-0">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </div>
          <div>
            <h3 className="text-[10px] font-black tracking-[0.2em] uppercase text-medical-green-600">
              Alquimia LMS
            </h3>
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
              if (e.key === 'Enter') promptModal.onConfirm?.(e.currentTarget.value);
              if (e.key === 'Escape') promptModal.onCancel?.();
            }}
            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-700 outline-none focus:border-medical-green-500 focus:bg-white transition-all shadow-inner font-medium placeholder:text-slate-400"
          />
        </div>
        <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
          <button
            onClick={promptModal.onCancel}
            className="px-5 py-2.5 rounded-xl text-[10px] font-bold text-slate-500 hover:bg-slate-200 transition-all uppercase tracking-[0.15em]"
          >
            Cancelar
          </button>
          <button
            onClick={() => {
              const el = document.getElementById('prompt-modal-input') as HTMLInputElement | null;
              promptModal.onConfirm?.(el ? el.value : '');
            }}
            className="px-5 py-2.5 rounded-xl text-[10px] font-black text-white bg-medical-green-600 hover:bg-medical-green-700 shadow-md transition-all uppercase tracking-[0.15em]"
          >
            Confirmar
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

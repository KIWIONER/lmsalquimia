'use client';

import React from 'react';
import { Lock } from 'lucide-react';

const AIStudyButton = () => {
  return (
    <button
      type="button"
      disabled
      aria-disabled="true"
      title="Bloqueado temporalmente"
      className="flex items-center gap-3 px-8 py-3.5 rounded-full text-[11px] font-black uppercase tracking-[0.15em] shadow-sm border border-slate-200 bg-slate-200 text-slate-400 cursor-not-allowed select-none relative z-[60]"
    >
      <div className="w-6 h-6 rounded-lg flex items-center justify-center bg-slate-300 text-slate-500">
        <Lock size={14} aria-hidden="true" />
      </div>
      <span>Estudia con IA</span>
    </button>
  );
};

export default AIStudyButton;

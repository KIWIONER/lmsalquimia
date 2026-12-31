'use client';

import React from 'react';
import { Brain, Lock } from 'lucide-react';
import { useChatStore } from '../store/chatStore';
import { useUIStore } from '../store/uiStore';

const AIStudyButton = () => {
  const { toggleChat, isOpen } = useChatStore();
  const userRole = useUIStore((state) => state.userRole);
  const isApprovedUser = useUIStore((state) => state.isApprovedUser);
  const isPaused = process.env.NEXT_PUBLIC_PAUSE_CEREBRO_AI === 'true';

  const canUseAssistant =
    !isPaused &&
    isApprovedUser &&
    (userRole === 'student' || userRole === 'teacher' || userRole === 'admin');

  if (!canUseAssistant) {
    const titleText = isPaused
      ? 'Asistente temporalmente en mantenimiento'
      : 'Inicia sesión con una cuenta aprobada para usar el asistente';

    return (
      <button
        type="button"
        disabled
        aria-disabled="true"
        title={titleText}
        className="flex items-center gap-3 px-8 py-3.5 rounded-full text-[11px] font-black uppercase tracking-[0.15em] shadow-sm border border-slate-200 bg-slate-200 text-slate-400 cursor-not-allowed select-none relative z-[60]"
      >
        <div className="w-6 h-6 rounded-lg flex items-center justify-center bg-slate-300 text-slate-500">
          <Lock size={14} aria-hidden="true" />
        </div>
        <span>{isPaused ? 'IA en pausa' : 'Estudia con IA'}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleChat();
      }}
      className={`flex items-center gap-3 px-8 py-3.5 rounded-full text-[11px] font-black uppercase tracking-[0.15em] transition-all shadow-xl active:scale-95 group border-none cursor-pointer relative z-[60] ${
        isOpen
          ? 'bg-medical-green-600 text-white shadow-medical-green-600/30 scale-[1.02]'
          : 'bg-slate-900 text-white hover:bg-slate-800 shadow-slate-900/20'
      }`}
    >
      <div
        className={`w-6 h-6 rounded-lg flex items-center justify-center transition-colors ${
          isOpen ? 'bg-medical-green-500' : 'bg-slate-800 group-hover:bg-medical-green-500'
        }`}
      >
        <Brain size={16} className={isOpen ? 'animate-pulse' : ''} />
      </div>
      <span>{isOpen ? 'Cerrar Agente' : 'Estudia con IA'}</span>
    </button>
  );
};

export default AIStudyButton;

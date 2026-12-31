import React from 'react';

export default function Loading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="min-h-[50vh] flex flex-col items-center justify-center p-8 gap-3 bg-slate-50"
    >
      <div className="w-10 h-10 border-4 border-slate-200 border-t-emerald-600 rounded-full animate-spin" />
      <p className="text-xs font-bold uppercase tracking-widest text-slate-500">
        Cargando contenido...
      </p>
    </div>
  );
}

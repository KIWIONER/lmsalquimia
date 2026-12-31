'use client';

import React from 'react';
import FullCalendar from '@/components/FullCalendar';
import AdminProtectedRoute from '@/components/admin/AdminProtectedRoute';

export default function AdminCalendarioPage() {
  return (
    <AdminProtectedRoute>
      <div className="p-4 sm:p-6 lg:p-8">
        <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-black text-slate-800 uppercase tracking-tighter">
              Panel de Control: <span className="text-medical-green-500">Calendario</span>
            </h1>
            <p className="text-slate-400 text-xs sm:text-sm font-bold uppercase tracking-widest mt-1">
              Gestión de fechas críticas y eventos para alumnos
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Disponible en próxima versión"
              className="px-4 sm:px-6 py-3 bg-white border border-slate-200 rounded-2xl text-xs font-black uppercase tracking-widest text-slate-400 cursor-not-allowed opacity-70 shadow-sm"
            >
              Exportar ICS · Próximamente
            </button>
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Disponible en próxima versión"
              className="px-4 sm:px-6 py-3 bg-slate-300 text-slate-500 rounded-2xl text-xs font-black uppercase tracking-widest cursor-not-allowed shadow-sm"
            >
              Añadir Evento · Próximamente
            </button>
          </div>
        </div>

        <div className="bg-white rounded-3xl lg:rounded-[3rem] border border-slate-100 shadow-2xl shadow-slate-200/50 overflow-hidden">
          <FullCalendar />
        </div>
      </div>
    </AdminProtectedRoute>
  );
}

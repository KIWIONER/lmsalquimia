'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Mail,
  Plus,
  Shield,
  Trash2,
  User,
} from 'lucide-react';
import NotificationEmailCard from '@/components/profile/NotificationEmailCard';
import SetPasswordForm from '@/components/auth/SetPasswordForm';
import type { ProfileSubjectItem, SubjectMemberDTO } from '@/lib/domain/subjectMembers';
import { formatApiErrorForDisplay, parseApiError } from '@/lib/shared/apiError';

type ProfileTab = 'cuenta' | 'notificaciones' | 'asignaturas' | 'centro';

interface ProfileData {
  id: string;
  email: string;
  display_name: string;
  role: 'student' | 'teacher' | 'admin';
  tenant_id: string;
}

interface CenterSummary {
  total_users: number;
  teachers: number;
  students: number;
  admins: number;
}

const ROLE_BADGE: Record<ProfileData['role'], { label: string; cls: string }> = {
  student: { label: 'Estudiante', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  teacher: { label: 'Profesor', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  admin: { label: 'Administrador', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
};

export default function ProfileWorkspace({ initialTab = 'cuenta' }: { initialTab?: string }) {
  const normalizedInitial: ProfileTab =
    initialTab === 'notificaciones' || initialTab === 'asignaturas' || initialTab === 'centro'
      ? initialTab
      : 'cuenta';

  const [activeTab, setActiveTab] = useState<ProfileTab>(normalizedInitial);
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [editableSubjects, setEditableSubjects] = useState<ProfileSubjectItem[]>([]);
  const [collaboratorSubjects, setCollaboratorSubjects] = useState<ProfileSubjectItem[]>([]);
  const [centerSummary, setCenterSummary] = useState<CenterSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  // Gestión de colaboradores por asignatura
  const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null);
  const [collabMap, setCollabMap] = useState<Record<string, SubjectMemberDTO[]>>({});
  const [newCollabEmail, setNewCollabEmail] = useState('');
  const [collabBusy, setCollabBusy] = useState(false);

  const loadProfile = async () => {
    setLoading(true);
    setNotice(null);
    try {
      const response = await fetch('/api/profile', { cache: 'no-store' });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
        return;
      }
      const data = await response.json();
      setProfile(data.profile ?? null);
      setDisplayName(data.profile?.display_name ?? '');
      setEditableSubjects(Array.isArray(data.editableSubjects) ? data.editableSubjects : []);
      setCollaboratorSubjects(
        Array.isArray(data.collaboratorSubjects) ? data.collaboratorSubjects : []
      );
      setCenterSummary(data.centerSummary ?? null);
    } catch {
      setNotice({ type: 'error', text: 'No se pudo cargar tu perfil en este momento.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfile();
  }, []);

  const loadCollaborators = async (subjectId: string) => {
    const response = await fetch(`/api/subjects/${subjectId}/collaborators`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
      return;
    }
    const data = await response.json();
    setCollabMap((prev) => ({
      ...prev,
      [subjectId]: Array.isArray(data.collaborators) ? data.collaborators : [],
    }));
  };

  const handleToggleSubject = (subjectId: string) => {
    if (expandedSubjectId === subjectId) {
      setExpandedSubjectId(null);
      return;
    }
    setExpandedSubjectId(subjectId);
    void loadCollaborators(subjectId);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim() || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const response = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: displayName.trim() }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
        return;
      }
      const data = await response.json();
      setProfile((prev) =>
        prev ? { ...prev, display_name: data.profile?.display_name ?? displayName.trim() } : prev
      );
      setNotice({ type: 'ok', text: 'Nombre visible actualizado correctamente.' });
    } finally {
      setSaving(false);
    }
  };

  const handleAddCollaborator = async (e: React.FormEvent, subjectId: string) => {
    e.preventDefault();
    if (!newCollabEmail.trim() || collabBusy) return;
    setCollabBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/subjects/${subjectId}/collaborators`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: newCollabEmail.trim(),
          can_edit_drafts: false,
          can_manage_tasks: false,
          can_view_progress: false,
        }),
      });
      if (!response.ok) {
        const parsed = await parseApiError(response);
        setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
        return;
      }
      setNewCollabEmail('');
      await loadCollaborators(subjectId);
      setNotice({ type: 'ok', text: 'Colaborador añadido con permisos restringidos por defecto.' });
    } finally {
      setCollabBusy(false);
    }
  };

  const handleTogglePermission = async (
    subjectId: string,
    member: SubjectMemberDTO,
    field: 'can_edit_drafts' | 'can_manage_tasks' | 'can_view_progress'
  ) => {
    setNotice(null);
    const response = await fetch(`/api/subjects/${subjectId}/collaborators`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_id: member.user_id,
        [field]: !member[field],
      }),
    });
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
      return;
    }
    await loadCollaborators(subjectId);
  };

  const handleRevokeCollaborator = async (subjectId: string, userId: string) => {
    setNotice(null);
    const response = await fetch(`/api/subjects/${subjectId}/collaborators`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId }),
    });
    if (!response.ok) {
      const parsed = await parseApiError(response);
      setNotice({ type: 'error', text: formatApiErrorForDisplay(parsed) });
      return;
    }
    await loadCollaborators(subjectId);
    setNotice({ type: 'ok', text: 'Colaborador revocado correctamente.' });
  };

  const isStaff = profile?.role === 'teacher' || profile?.role === 'admin';
  const isAdmin = profile?.role === 'admin';

  const tabs: Array<{ id: ProfileTab; label: string; icon: React.ComponentType<{ size?: number }> }> =
    [
      { id: 'cuenta', label: 'Cuenta', icon: User },
      { id: 'notificaciones', label: 'Notificaciones', icon: Mail },
      ...(isStaff ? [{ id: 'asignaturas' as const, label: 'Mis asignaturas', icon: BookOpen }] : []),
      ...(isAdmin ? [{ id: 'centro' as const, label: 'Centro', icon: Building2 }] : []),
    ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto w-full space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">Mi perfil</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Gestiona tu cuenta, correo de avisos y permisos por asignatura.
          </p>
        </div>
        {profile && (
          <span
            className={`self-start sm:self-auto px-3 py-1 rounded-full text-xs font-bold border ${
              ROLE_BADGE[profile.role].cls
            }`}
          >
            {ROLE_BADGE[profile.role].label}
          </span>
        )}
      </header>

      {/* Navegación por pestañas */}
      <nav
        aria-label="Secciones del perfil"
        className="flex flex-wrap gap-2 bg-white border border-slate-200 rounded-2xl p-2"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon size={14} aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`rounded-2xl px-4 py-3 text-xs font-medium flex items-center gap-2 border ${
            notice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          {notice.type === 'error' ? (
            <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 size={15} className="shrink-0" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
          Cargando perfil...
        </div>
      ) : activeTab === 'cuenta' && profile ? (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-5">
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="profile-display-name" className="text-xs font-bold text-slate-700">
                  Nombre visible
                </label>
                <input
                  id="profile-display-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-900"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Email institucional
                  </p>
                  <p className="text-xs font-semibold text-slate-800 break-all mt-1">
                    {profile.email}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Rol de centro
                  </p>
                  <p className="text-xs font-semibold text-slate-800 mt-1">
                    {ROLE_BADGE[profile.role].label}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Centro (tenant)
                  </p>
                  <p className="text-xs font-semibold text-slate-800 mt-1">{profile.tenant_id}</p>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 disabled:opacity-60"
                >
                  {saving ? 'Guardando...' : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </section>

          <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Contraseña</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Establece o actualiza la contraseña para iniciar sesión con tu correo electrónico.
              </p>
            </div>
            <SetPasswordForm mode="profile" />
          </section>
        </div>
      ) : activeTab === 'notificaciones' ? (
        <div className="space-y-4">
          <NotificationEmailCard />
          <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Sincronización de calendario</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Descarga tus exámenes, entregas y clases en formato estándar .ics (RFC 5545).
              </p>
            </div>
            <a
              href="/api/calendar/export.ics"
              className="inline-flex items-center gap-2 self-start sm:self-auto px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-800"
            >
              <Download size={14} aria-hidden="true" />
              Exportar ICS
            </a>
          </section>
        </div>
      ) : activeTab === 'asignaturas' && isStaff ? (
        <div className="space-y-6">
          {/* Bloque Editor titular */}
          <section className="space-y-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-700">
              Editor titular ({editableSubjects.length})
            </h2>
            {editableSubjects.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-6 text-xs text-slate-500">
                No tienes asignaturas asignadas como editor titular.
              </div>
            ) : (
              <div className="space-y-3">
                {editableSubjects.map((subject) => {
                  const isExpanded = expandedSubjectId === subject.id;
                  const members = collabMap[subject.id] ?? [];
                  return (
                    <div
                      key={subject.id}
                      className="bg-white border border-slate-200 rounded-2xl overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSubject(subject.id)}
                        className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50"
                      >
                        <div>
                          <p className="text-sm font-bold text-slate-900">{subject.nombre}</p>
                          <p className="text-[11px] text-slate-500">Slug: {subject.slug}</p>
                        </div>
                        <div className="inline-flex items-center gap-2 text-xs font-bold text-slate-600">
                          <span>Colaboradores</span>
                          {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="border-t border-slate-100 p-4 space-y-4 bg-slate-50/60">
                          <form
                            onSubmit={(e) => void handleAddCollaborator(e, subject.id)}
                            className="flex flex-col sm:flex-row gap-2"
                          >
                            <input
                              type="email"
                              required
                              value={newCollabEmail}
                              onChange={(e) => setNewCollabEmail(e.target.value)}
                              placeholder="email-del-colaborador@centro.com"
                              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm"
                            />
                            <button
                              type="submit"
                              disabled={collabBusy}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
                            >
                              <Plus size={14} aria-hidden="true" />
                              Añadir colaborador
                            </button>
                          </form>

                          {members.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              Aún no has añadido colaboradores a esta asignatura.
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {members.map((member) => (
                                <div
                                  key={member.user_id}
                                  className="bg-white border border-slate-200 rounded-xl p-3 space-y-2"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                      <p className="text-xs font-bold text-slate-900">
                                        {member.display_name}
                                      </p>
                                      <p className="text-[11px] text-slate-500">{member.email}</p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleRevokeCollaborator(subject.id, member.user_id)
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 text-[11px] font-bold"
                                    >
                                      <Trash2 size={12} aria-hidden="true" />
                                      Revocar
                                    </button>
                                  </div>

                                  <div className="flex flex-wrap gap-3 text-xs">
                                    {(
                                      [
                                        { key: 'can_edit_drafts', label: 'Editar borradores' },
                                        { key: 'can_manage_tasks', label: 'Gestionar tareas y notas' },
                                        { key: 'can_view_progress', label: 'Ver avance de alumnos' },
                                      ] as const
                                    ).map((perm) => (
                                      <label
                                        key={perm.key}
                                        className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={member[perm.key]}
                                          onChange={() =>
                                            void handleTogglePermission(
                                              subject.id,
                                              member,
                                              perm.key
                                            )
                                          }
                                          className="rounded border-slate-300 text-medical-green-600 focus:ring-medical-green-500"
                                        />
                                        <span>{perm.label}</span>
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Bloque Colaborador (solo lectura) */}
          <section className="space-y-3">
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-700">
              Colaborador ({collaboratorSubjects.length})
            </h2>
            {collaboratorSubjects.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-6 text-xs text-slate-500">
                No figuras como colaborador en otras asignaturas.
              </div>
            ) : (
              <div className="space-y-3">
                {collaboratorSubjects.map((subject) => (
                  <div
                    key={subject.id}
                    className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{subject.nombre}</p>
                        <p className="text-[11px] text-slate-500">
                          Editor responsable: {subject.editor_name ?? 'Editor'}
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-600">
                        <Shield size={11} aria-hidden="true" />
                        Solo lectura
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-full border font-semibold ${
                          subject.can_edit_drafts
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-50 border-slate-200 text-slate-400'
                        }`}
                      >
                        Editar borradores: {subject.can_edit_drafts ? 'Sí' : 'No'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full border font-semibold ${
                          subject.can_manage_tasks
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-50 border-slate-200 text-slate-400'
                        }`}
                      >
                        Tareas y notas: {subject.can_manage_tasks ? 'Sí' : 'No'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full border font-semibold ${
                          subject.can_view_progress
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-50 border-slate-200 text-slate-400'
                        }`}
                      >
                        Ver avance: {subject.can_view_progress ? 'Sí' : 'No'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : activeTab === 'centro' && isAdmin ? (
        <section className="space-y-4">
          {centerSummary && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-slate-500">Total usuarios</p>
                <p className="text-2xl font-black text-slate-900 mt-1">
                  {centerSummary.total_users}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-indigo-700">Profesores</p>
                <p className="text-2xl font-black text-indigo-900 mt-1">
                  {centerSummary.teachers}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-sky-700">Alumnos</p>
                <p className="text-2xl font-black text-sky-900 mt-1">{centerSummary.students}</p>
              </div>
              <div className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold text-emerald-700">Administradores</p>
                <p className="text-2xl font-black text-emerald-900 mt-1">
                  {centerSummary.admins}
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <Link
              href="/admin/alumnos"
              className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800"
            >
              Ir a avance de alumnos
            </Link>
            <Link
              href="/admin/calendario"
              className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs font-bold hover:bg-slate-50"
            >
              Ir a calendario del centro
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}

'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { extractRoleFromSupabaseUser, isUserApproved } from '@/lib/auth/roles';

interface LoginUser {
    id?: string;
    email?: string;
    role?: string;
    [key: string]: unknown;
}

interface LoginFormProps {
    onLogin?: (session: LoginUser) => void;
}

const LoginForm: React.FC<LoginFormProps> = ({ onLogin }) => {
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const supabase = createClient();

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError(null);

        try {
            const { data, error: authError } = await supabase.auth.signInWithPassword({
                email: email.trim(),
                password,
            });

            if (authError || !data?.user) {
                throw new Error(authError?.message || 'Credenciales incorrectas');
            }

            const role = extractRoleFromSupabaseUser(data.user);
            const approved = isUserApproved(data.user);

            if (role !== 'admin' && role !== 'teacher') {
                await supabase.auth.signOut().catch(() => {});
                throw new Error('Esta cuenta no tiene permisos para acceder al panel docente.');
            }

            if (role === 'teacher' && !approved) {
                await supabase.auth.signOut().catch(() => {});
                throw new Error('Tu cuenta docente está pendiente de aprobación por el administrador.');
            }

            if (onLogin) {
                onLogin({
                    id: data.user.id,
                    email: data.user.email,
                    role,
                });
            }
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Error al autenticar en el panel');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
            <div className="w-full max-w-md bg-white rounded-[2.5rem] shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-500">
                <div className="p-10 pb-6 text-center border-b border-slate-50 bg-slate-50/50">
                    <div className="w-20 h-20 rounded-[2rem] bg-white shadow-xl flex items-center justify-center text-5xl mx-auto mb-6 border border-slate-100">
                        🏺
                    </div>
                    <h2 className="text-2xl font-black text-slate-800 tracking-tight uppercase">
                        Panel Docente
                    </h2>
                    <p className="text-slate-400 text-xs font-bold uppercase tracking-widest mt-2">
                        Alquimia <span className="text-medical-green-600">Supabase Auth</span>
                    </p>
                </div>

                <form onSubmit={handleSubmit} className="p-10 space-y-6">
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">
                            Email de Administrador o Docente
                        </label>
                        <input
                            type="email"
                            name="email"
                            autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-6 py-4 text-sm outline-none focus:border-medical-green-500 focus:bg-white transition-all shadow-inner font-medium text-slate-800"
                            placeholder="director@lmsalquimia.com"
                        />
                    </div>
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 ml-1">
                            Contraseña
                        </label>
                        <input
                            type="password"
                            name="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                            className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-6 py-4 text-sm outline-none focus:border-medical-green-500 focus:bg-white transition-all shadow-inner font-medium text-slate-800"
                            placeholder="••••••••"
                        />
                    </div>

                    {error && (
                        <div className="p-4 bg-red-50 border border-red-100 rounded-2xl flex items-center gap-3">
                            <p className="text-[11px] font-bold text-red-600">{error}</p>
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full bg-slate-900 text-white rounded-2xl py-4 font-black uppercase tracking-[0.2em] text-xs hover:bg-slate-800 shadow-xl shadow-slate-900/20 active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-3 mt-4"
                    >
                        {loading ? (
                            <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                        ) : (
                            <span>Entrar al Panel</span>
                        )}
                    </button>
                </form>

                <div className="px-10 pb-10 space-y-3 text-center">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest leading-relaxed">
                        Solo cuentas con rol admin o teacher aprobado.
                    </p>
                    <Link
                        href="/login/profesor?tab=request"
                        className="text-xs font-bold text-emerald-700 hover:underline"
                    >
                        Solicitar acceso docente
                    </Link>
                </div>
            </div>
        </div>
    );
};

export default LoginForm;

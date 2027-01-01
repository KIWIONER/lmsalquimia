import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient as createBrowserSupabase } from '@/lib/supabase/client';
import { isCardDocumentSlug, saveUnitCompletion } from '@/lib/domain/lessonProgress';

export interface Unit {
    id?: string;
    nombre: string;
    url: string;
    carpeta: string;
    slug: string;
    completado?: boolean;
    estado?: 'borrador' | 'publicado';
}

export interface Module {
    id: string; // carpeta slug
    name: string; // carpeta (cleaned)
    units: Unit[];
    firstUnit?: Unit;
}

export function slugify(text: string): string {
    return text
        .trim()
        .replace(/\.(pdf|PDF|docx|DOCX|doc|DOC|zip|ZIP)$/, "") // Quitar extensiones
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "") // Quitar acentos
        .replace(/[^a-zA-Z0-9-]/g, "-") // Reemplazar caracteres raros por guiones
        .replace(/-+/g, "-") // Evitar guiones dobles
        .toLowerCase()
        .replace(/-$/, "") // Quitar guion final si quedara
        .replace(/^-/, ""); // Quitar guion inicial si quedara
}

/**
 * Obtiene toda la estructura de la biblioteca desde la base de datos (esquema nutricionista),
 * opcionalmente cruzada con el progreso del estudiante autenticado (fail-closed si no hay userId).
 */
export async function getLibraryStructure(
    userId?: string | null,
    client?: SupabaseClient
): Promise<Module[]> {
    const db = client ?? createBrowserSupabase();
    const { data: documents, error: docError } = await db
        .schema('nutricionista')
        .from('documentos')
        .select('id, nombre, carpeta, url, estado')
        .eq('estado', 'publicado')
        .order('carpeta', { ascending: true })
        .order('nombre', { ascending: true });

    if (docError) {
        console.warn('Aviso Supabase: No se pudo conectar con la base de datos (credenciales por defecto o servidor no alcanzable).', docError.message || docError);
        return [];
    }

    const completedUnidades = new Set<string>();
    const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
    if (cleanUserId) {
        const { data: progress, error: progError } = await db
            .schema('nutricionista')
            .from('pasos_completados')
            .select('document_slug')
            .eq('user_id', cleanUserId);

        if (progError) {
            console.warn('Student progress not found or table missing. Defaulting to unread.', progError.message);
        } else {
            for (const p of progress || []) {
                if (typeof p.document_slug === 'string') {
                    const slug = p.document_slug.trim();
                    if (slug && !isCardDocumentSlug(slug)) {
                        completedUnidades.add(slug);
                    }
                }
            }
        }
    }

    // Agrupar por carpeta
    const agrupados = (documents as (Unit & { id: string })[]).reduce((acc: Record<string, Module>, doc) => {
        const carpetaRaw = doc.carpeta || 'Sin Carpeta';
        const nombreRaw = doc.nombre || 'Documento sin nombre';
        
        const carpetaId = carpetaRaw.trim().toLowerCase();
        const nombreLimpio = nombreRaw.trim();
        
        if (nombreLimpio.toLowerCase().includes('.emptyfolderplaceholder')) return acc;

        const slug = slugify(nombreLimpio);

        if (!acc[carpetaId]) {
            acc[carpetaId] = {
                id: carpetaId,
                name: carpetaId.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
                units: []
            };
        }
        acc[carpetaId].units.push({
            id: doc.id,
            url: doc.url,
            nombre: nombreLimpio,
            carpeta: carpetaId,
            slug,
            completado: completedUnidades.has(doc.id) || completedUnidades.has(slug)
        });
        return acc;
    }, {});

    return Object.values(agrupados).map(mod => ({
        ...mod,
        units: mod.units.sort((a, b) => a.nombre.localeCompare(b.nombre, undefined, { numeric: true, sensitivity: 'base' })),
        firstUnit: mod.units[0]
    }));
}

/**
 * Obtiene el total de documentos indexados (excluyendo placeholders).
 */
export async function getTotalDocumentCount(): Promise<number> {
    const structure = await getLibraryStructure();
    return structure.reduce((total, mod) => total + mod.units.length, 0);
}

/**
 * Helpers para compatibilidad con componentes existentes
 */
export async function getModules(): Promise<Module[]> {
    return await getLibraryStructure();
}

export async function getModuleUnits(moduleId: string): Promise<string[]> {
    const structure = await getLibraryStructure();
    const module = structure.find(m => m.id === moduleId);
    return module ? module.units.map(u => u.nombre) : [];
}

export async function getUnitByName(moduleId: string, unitName: string): Promise<Unit | null> {
    const structure = await getLibraryStructure();
    const module = structure.find(m => m.id === moduleId);
    if (!module) return null;
    return module.units.find(u => u.nombre === unitName) || null;
}

export function getUnitUrlByRecord(unit: Unit) {
    return unit.url;
}

// Mantener para compatibilidad mientras se refactorizan rutas
export async function getUnitUrl(moduleId: string, unitName: string): Promise<string> {
    const unit = await getUnitByName(moduleId, unitName);
    return unit ? unit.url : '';
}

/**
 * Toggles the read status of a unit in Supabase for an authenticated user (fail-closed).
 */
export async function toggleUnitProgress(
    unidad: string,
    isRead: boolean,
    userId: string,
    client?: SupabaseClient
) {
    const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
    if (!cleanUserId) {
        throw new Error('Se requiere una sesión de usuario válida para actualizar el progreso.');
    }
    const db = client ?? createBrowserSupabase();
    return await saveUnitCompletion(db, {
        userId: cleanUserId,
        unidad,
        completed: isRead,
    });
}

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canRoleAccessPath,
  getLoginPathForRoute,
  isProtectedRoute,
} from "@/lib/auth/routePermissions";
import { mapAuthErrorToSpanish } from "@/lib/auth/authErrorMessages";
import { getLibraryStructure } from "@/lib/domain/books";
import { UNIT_COMPLETE_PASO_ID } from "@/lib/domain/lessonProgress";

describe("PR 3: routePermissions matriz única por rol", () => {
  it("permite rutas públicas a cualquiera y clasifica rutas protegidas", () => {
    expect(isProtectedRoute("/")).toBe(false);
    expect(isProtectedRoute("/login")).toBe(false);
    expect(canRoleAccessPath("/", null)).toBe(true);
    expect(isProtectedRoute("/dashboard")).toBe(true);
    expect(isProtectedRoute("/leccion/bioquimica/ud01")).toBe(true);
    expect(isProtectedRoute("/admin/calendario")).toBe(true);
  });

  it("permite /dashboard, /biblioteca, /calendario y /leccion/* a todos los roles aprobados", () => {
    for (const path of ["/dashboard", "/biblioteca", "/calendario", "/leccion/m1/u1"]) {
      expect(canRoleAccessPath(path, null)).toBe(false);
      expect(canRoleAccessPath(path, "student")).toBe(true);
      expect(canRoleAccessPath(path, "teacher")).toBe(true);
      expect(canRoleAccessPath(path, "admin")).toBe(true);
    }
  });

  it("permite /planificacion a roles aprobados y restringe /evaluacion e /historial solo a admin", () => {
    expect(canRoleAccessPath("/planificacion", null)).toBe(false);
    expect(canRoleAccessPath("/planificacion", "student")).toBe(true);
    expect(canRoleAccessPath("/planificacion", "teacher")).toBe(true);
    expect(canRoleAccessPath("/planificacion", "admin")).toBe(true);

    for (const path of ["/evaluacion", "/historial"]) {
      expect(canRoleAccessPath(path, "student")).toBe(false);
      expect(canRoleAccessPath(path, "teacher")).toBe(false);
      expect(canRoleAccessPath(path, "admin")).toBe(true);
    }
  });

  it("restringe /admin y /admin/* a teacher y admin, con login docente", () => {
    expect(canRoleAccessPath("/admin", "student")).toBe(false);
    expect(canRoleAccessPath("/admin", "teacher")).toBe(true);
    expect(canRoleAccessPath("/admin", "admin")).toBe(true);
    expect(canRoleAccessPath("/admin/calendario", "student")).toBe(false);
    expect(canRoleAccessPath("/admin/calendario", "teacher")).toBe(true);
    expect(getLoginPathForRoute("/admin/calendario", "student")).toBe("/login/profesor");
    expect(getLoginPathForRoute("/dashboard", "student")).toBe("/login/alumno");
  });
});

describe("PR 3: AIStudyButton habilitado para roles aprobados", () => {
  it("no bloquea por isFullAdmin y usa isApprovedUser + feature flag de pausa", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/AIStudyButton.tsx"),
      "utf8"
    );

    expect(source).not.toContain("isFullAdmin");
    expect(source).not.toContain("Disponible solo para administradores");
    expect(source).toContain("isApprovedUser");
    expect(source).toContain("NEXT_PUBLIC_PAUSE_CEREBRO_AI");
  });
});

describe("PR 3: mapeo de errores de Supabase Auth a español", () => {
  it("traduce errores comunes sin exponer textos crudos en inglés", () => {
    expect(mapAuthErrorToSpanish("Invalid login credentials")).toMatch(/incorrectos/i);
    expect(mapAuthErrorToSpanish("Email not confirmed")).toMatch(/confirmar tu correo/i);
    expect(mapAuthErrorToSpanish("Too many requests")).toMatch(/demasiados intentos/i);
    expect(mapAuthErrorToSpanish("Failed to fetch")).toMatch(/conexión/i);
    expect(mapAuthErrorToSpanish("Weird internal error")).not.toContain("Weird");
  });
});

describe("PR 3: books.ts alineado con pasos_completados (unidad + paso_id)", () => {
  it("consulta pasos_completados por unidad y paso_id='unit_complete'", async () => {
    const eqCalls: Array<[string, string]> = [];
    const schemaMock = vi.fn(() => ({
      from: vi.fn((table: string) => {
        if (table === "documentos") {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  order: async () => ({
                    data: [
                      {
                        id: "doc-1",
                        nombre: "Tema 1.pdf",
                        carpeta: "bioquimica",
                        url: "https://example.com/1.pdf",
                        estado: "publicado",
                      },
                      {
                        id: "doc-2",
                        nombre: "Tema 2.pdf",
                        carpeta: "bioquimica",
                        url: "https://example.com/2.pdf",
                        estado: "publicado",
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }

        return {
          select: vi.fn((cols: string) => {
            expect(cols).toBe("unidad");
            const chain = {
              eq: vi.fn((col: string, val: string) => {
                eqCalls.push([col, val]);
                if (eqCalls.length === 2) {
                  return Promise.resolve({
                    data: [{ unidad: "doc-1" }],
                    error: null,
                  });
                }
                return chain;
              }),
            };
            return chain;
          }),
        };
      }),
    }));

    const modules = await getLibraryStructure("user-123", {
      schema: schemaMock,
    } as unknown as SupabaseClient);

    expect(eqCalls).toEqual([
      ["user_id", "user-123"],
      ["paso_id", UNIT_COMPLETE_PASO_ID],
    ]);
    expect(modules).toHaveLength(1);
    expect(modules[0].units[0].completado).toBe(true);
    expect(modules[0].units[1].completado).toBe(false);
  });
});

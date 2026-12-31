import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  GENERIC_PROGRESS_ERROR_MESSAGE,
  UNAUTHENTICATED_PROGRESS_MESSAGE,
  UNIT_COMPLETE_PASO_ID,
  readUnitCompletion,
  saveUnitCompletion,
} from "@/lib/domain/lessonProgress";

function createMockSupabase(overrides?: {
  insertResult?: { error: { code?: string; message?: string } | null };
  deleteResult?: { error: { code?: string; message?: string } | null };
  selectResult?: { data: { id: string } | null; error: { message?: string } | null };
}) {
  const insert = vi.fn().mockResolvedValue(overrides?.insertResult ?? { error: null });
  const eq = vi.fn();
  const deleteChain = { eq };
  eq.mockImplementation(() => {
    if (eq.mock.calls.length === 3) {
      return Promise.resolve(overrides?.deleteResult ?? { error: null });
    }
    return deleteChain;
  });
  const del = vi.fn(() => deleteChain);

  const selectEq = vi.fn();
  const maybeSingle = vi
    .fn()
    .mockResolvedValue(overrides?.selectResult ?? { data: { id: "row-1" }, error: null });
  const selectChain = { eq: selectEq, maybeSingle };
  selectEq.mockReturnValue(selectChain);
  const select = vi.fn(() => selectChain);

  const from = vi.fn(() => ({ insert, delete: del, select }));
  const schema = vi.fn(() => ({ from }));

  return {
    client: { schema } as unknown as SupabaseClient,
    spies: { schema, from, insert, del, eq, select, selectEq, maybeSingle },
  };
}

describe("PR 1: progreso de lección alineado a pasos_completados", () => {
  it("no escribe en BD sin sesión válida y devuelve aviso discreto", async () => {
    const { client, spies } = createMockSupabase();

    const result = await saveUnitCompletion(client, {
      userId: "",
      unidad: "doc-123",
      completed: true,
    });

    expect(result).toEqual({
      ok: false,
      reason: "unauthenticated",
      message: UNAUTHENTICATED_PROGRESS_MESSAGE,
    });
    expect(spies.schema).not.toHaveBeenCalled();
    expect(spies.insert).not.toHaveBeenCalled();
    expect(spies.del).not.toHaveBeenCalled();
  });

  it("usa INSERT con user_id, unidad y paso_id TEXT al completar", async () => {
    const { client, spies } = createMockSupabase();

    const result = await saveUnitCompletion(client, {
      userId: "user-abc",
      unidad: "doc-123",
      completed: true,
    });

    expect(result).toEqual({ ok: true });
    expect(spies.schema).toHaveBeenCalledWith("nutricionista");
    expect(spies.from).toHaveBeenCalledWith("pasos_completados");
    expect(spies.insert).toHaveBeenCalledWith({
      user_id: "user-abc",
      unidad: "doc-123",
      paso_id: UNIT_COMPLETE_PASO_ID,
    });
  });

  it("trata conflicto de unicidad 23505 en INSERT como éxito idempotente", async () => {
    const { client } = createMockSupabase({
      insertResult: { error: { code: "23505", message: "duplicate key" } },
    });

    const result = await saveUnitCompletion(client, {
      userId: "user-abc",
      unidad: "doc-123",
      completed: true,
    });

    expect(result).toEqual({ ok: true });
  });

  it("usa DELETE por (user_id, unidad, paso_id) al desmarcar", async () => {
    const { client, spies } = createMockSupabase();

    const result = await saveUnitCompletion(client, {
      userId: "user-abc",
      unidad: "doc-123",
      completed: false,
    });

    expect(result).toEqual({ ok: true });
    expect(spies.del).toHaveBeenCalledTimes(1);
    expect(spies.eq).toHaveBeenNthCalledWith(1, "user_id", "user-abc");
    expect(spies.eq).toHaveBeenNthCalledWith(2, "unidad", "doc-123");
    expect(spies.eq).toHaveBeenNthCalledWith(3, "paso_id", UNIT_COMPLETE_PASO_ID);
  });

  it("devuelve error sanitizado sin filtrar detalles internos de BD", async () => {
    const { client } = createMockSupabase({
      insertResult: {
        error: { code: "42501", message: "new row violates row-level security policy" },
      },
    });

    const result = await saveUnitCompletion(client, {
      userId: "user-abc",
      unidad: "doc-123",
      completed: true,
    });

    expect(result).toEqual({
      ok: false,
      reason: "error",
      message: GENERIC_PROGRESS_ERROR_MESSAGE,
    });
    expect(result.ok ? "" : result.message).not.toContain("row-level security");
  });

  it("readUnitCompletion no consulta sin userId", async () => {
    const { client, spies } = createMockSupabase();
    expect(await readUnitCompletion(client, { userId: null, unidad: "doc-1" })).toBe(false);
    expect(spies.schema).not.toHaveBeenCalled();
  });

  it("LessonContentViewer usa createClient de ssr, no anonymous_user ni upsert", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/lesson/LessonContentViewer.tsx"),
      "utf8"
    );

    expect(source).toContain('from "@/lib/supabase/client"');
    expect(source).not.toContain('@/lib/shared/supabase');
    expect(source).not.toContain("anonymous_user");
    expect(source).not.toContain(".upsert(");
    expect(source).toContain("setIsCompletedUnit(previousStatus)");
    expect(source).toContain("setProgressNotice(");
  });
});

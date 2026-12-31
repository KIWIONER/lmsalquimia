import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { formatMutationWarnings } from "../components/admin/editor/hooks/useDocumentEditor";
import { toggleUnitProgress } from "../lib/domain/books";

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("PR 3: aislamiento de usuario y warnings de mutación", () => {
  it("no deja referencias literales a estudiante-demo en src/ fuera de tests", () => {
    const srcDir = path.resolve(process.cwd(), "src");
    const offenders = collectSourceFiles(srcDir).filter((file) =>
      fs.readFileSync(file, "utf8").includes("estudiante-demo")
    );
    expect(offenders).toEqual([]);
  });

  it("formatMutationWarnings extrae qdrantWarning y s3Warning explícitamente", () => {
    expect(formatMutationWarnings({})).toEqual([]);
    expect(
      formatMutationWarnings({
        qdrantWarning: "timeout indexando",
        s3Warning: "clave no encontrada",
      })
    ).toEqual([
      "Buscador del curso: timeout indexando",
      "Almacenamiento de archivos: clave no encontrada",
    ]);
  });

  it("toggleUnitProgress falla cerrado sin userId válido", async () => {
    await expect(toggleUnitProgress("tema-1", true, "")).rejects.toThrow(/sesión/i);
    await expect(toggleUnitProgress("tema-1", false, "   ")).rejects.toThrow(/sesión/i);
  });
});

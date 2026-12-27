import { test, expect } from "@playwright/test";

test.describe("Evaluación adaptativa en /evaluacion", () => {
  test("redirige /evaluacion a login y bloquea /api/cerebro sin sesión", async ({
    page,
    request,
  }) => {
    await page.goto("/evaluacion");
    await expect(page).toHaveURL(/\/login\/alumno\?next=%2Fevaluacion/);
    await expect(page.locator("body")).toBeVisible();

    const cerebroRes = await request.post("/api/cerebro", {
      data: { query: "¿Dónde ocurre la glucólisis?" },
    });
    expect(cerebroRes.status()).toBe(401);
  });
});

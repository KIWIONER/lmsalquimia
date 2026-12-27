import { test, expect } from "@playwright/test";

test.describe("Biblioteca y health check", () => {
  test("redirige /biblioteca a login sin sesión y responde /api/health en JSON", async ({
    page,
    request,
  }) => {
    await page.goto("/biblioteca");
    await expect(page).toHaveURL(/\/login\/alumno\?next=%2Fbiblioteca/);
    await expect(page.locator("body")).toBeVisible();

    const healthRes = await request.get("/api/health");
    const healthJson = await healthRes.json();
    expect(healthJson.service).toBe("alquimia-nextjs");
    expect(healthJson.dependencies).toBeTruthy();
  });
});

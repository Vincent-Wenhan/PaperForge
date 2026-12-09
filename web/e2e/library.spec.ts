import { expect, test } from "@playwright/test";

test("upload a PDF and open it from the mobile library", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  const sidebar = page.getByRole("complementary", { name: "Navigation", exact: true });
  await sidebar.locator('input[type="file"]').setInputFiles({
    name: "PaperForge library smoke.pdf", mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF"),
  });
  await sidebar.getByRole("button", { name: /PaperForge library smoke uploaded/ }).first().click();
  await expect(page.getByRole("heading", { name: "PaperForge library smoke" })).toBeVisible();
  await page.getByRole("button", { name: /Back to Library/i }).click();
  await expect(page.getByRole("main").getByRole("link", { name: /PaperForge library smoke/ }).first()).toBeVisible();
});

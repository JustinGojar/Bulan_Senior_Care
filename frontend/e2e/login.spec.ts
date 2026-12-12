import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("admin can sign in", async ({ page }) => {
  await login(page, "admin");
});

test("wrong password shows an error", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel(/email/i).fill("invalid-user@example.test");
  await page.getByLabel(/^password$/i).fill("wrong-password");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByText(/The provided credentials are incorrect/)).toBeVisible();
  await expect(page).not.toHaveURL(/dashboard/);
});

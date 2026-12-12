import { Page, expect } from "@playwright/test";

export async function login(page: Page, role: "admin" | "president") {
  const prefix = `E2E_${role.toUpperCase()}`;
  const email = process.env[`${prefix}_EMAIL`];
  const password = process.env[`${prefix}_PASSWORD`];
  if (!email || !password)
    throw new Error(`Set ${prefix}_EMAIL and ${prefix}_PASSWORD for the test account.`);
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/^password$/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expectLoggedIn(page);
}

export async function expectLoggedIn(page: Page) {
  await expect(page).toHaveURL(/dashboard/);
}

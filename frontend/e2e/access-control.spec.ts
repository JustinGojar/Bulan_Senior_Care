import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test.describe("Role-based access", () => {
  for (const path of ["/eligibility", "/users"]) {
    test(`president cannot open ${path}`, async ({ page }) => {
      await login(page, "president");
      await page.goto(`/bsca${path}`);
      await expect(page).toHaveURL(/\/unauthorized$/);
    });
  }
});

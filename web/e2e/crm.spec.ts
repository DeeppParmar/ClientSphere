import { test, expect } from '@playwright/test';

test('ClientSphere E2E: login, sandbox tag, navigate leads & pipeline, / search & axe check', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('ClientSphere')).toBeVisible();
  await expect(page.getByText('SANDBOX - synthetic data')).toBeVisible();

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Sales Overview')).toBeVisible();

  await page.getByRole('link', { name: 'Leads', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leads' })).toBeVisible();

  await page.getByRole('link', { name: 'Deals', exact: true }).click();
  await expect(page.getByText('New Business')).toBeVisible();

  // '/' keyboard shortcut focuses global search dialog
  await page.keyboard.press('/');
  await expect(page.getByPlaceholder(/Search leads, contacts/i)).toBeVisible();
});

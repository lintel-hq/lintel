// Accessibility scan: axe-core (@axe-core/playwright) over every screen and
// role, headless Chromium against the running SPA (vite preview, /v1 proxied
// to the real API on a seeded PostgreSQL 16 database). Fails (exit 1) on any
// serious or critical violation; moderate and minor ones are listed only.
// Fixtures, in order, on a DISPOSABLE database built from the four seeds:
// seed-accounts.ts, seed-move-in.ts, seed-inspections.ts --reports-only,
// seed-transfer.ts (the ADR0037 transfer pair TEN-EXTRA-20 to TEN-EXTRA-20-T).
// The run writes through the UI on that database (one condition record and
// one inspection perform on INSP-OUT-TEN-1205-02) so the performed view and
// the damage charge dialog are scanned too, completes TASK-EXTRA-01 so the
// Generate task dialog is scanned, and records one payment (A11Y-PAY-0001, GCash,
// OR A11Y-OR-0001) on BILL-TEN-1205-04 so the payment list and the receipt are
// scanned with an OR number and a method, then one more (A11Y-PAY-0003, OR A11Y-OR-0003)
// on BILL-TEN-1205-03, ui.tenant's own bill, so the tenant Payments page and its
// acknowledgement receipt (ADR0034) are scanned with a row; never point it at a shared DB.
// Usage: LINTEL_UI_PASSWORD=... node e2e/a11y.mjs [out-dir] [base-url]
// CHROMIUM_PATH overrides the browser binary (default /usr/bin/chromium).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { chromium } from 'playwright-core';

const out = process.argv[2] ?? 'a11y';
const base = process.argv[3] ?? 'http://127.0.0.1:4173';
const password = process.env.LINTEL_UI_PASSWORD;
if (!password) throw new Error('LINTEL_UI_PASSWORD is required');
mkdirSync(out, { recursive: true });

const ACCOUNTS = { admin: 'ui.admin@example.test', landlord: 'ui.landlord@example.test', tenant: 'ui.tenant@example.test' };
const FAIL_ON = new Set(['serious', 'critical']);
const STAFF = [1280];
const NARROW = [1280, 375];
const INSP = '/inspections/INSP-OUT-TEN-1205-02';

const openDialog = name => async page => {
  const correction = /^(Edit due date of|Cancel) (TASK-.+)$/.exec(name);
  if (correction && (page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole('button', { name: `More actions for ${correction[2]}`, exact: true }).click();
    await page.getByRole('menuitem', { name: correction[1] === 'Cancel' ? 'Cancel task' : 'Edit due date', exact: true }).click();
  } else {
    await page.getByRole('button', { name }).first().waitFor({ timeout: 15000 });
    await page.getByRole('button', { name }).first().click();
  }
  await page.getByRole('dialog').waitFor({ timeout: 15000 });
};
const submitEmpty = (open, name) => async page => {
  await open(page);
  await page.getByRole('dialog').getByRole('button', { name }).click();
};
const recordCondition = async page => {
  await page.getByRole('button', { name: 'Record condition' }).first().click();
  await page.getByLabel('Condition', { exact: true }).fill('damaged');
  await page.getByLabel('Notes', { exact: true }).fill('Synthetic cabinet door split at the hinge');
  await page.getByRole('dialog').getByRole('button', { name: 'Record condition' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
};
const perform = async page => {
  await page.getByRole('button', { name: 'Mark inspection performed' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark performed' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
};
const completeTask = async page => {
  await page.getByRole('button', { name: 'Complete TASK-EXTRA-01' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Complete task' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
};
// ADR0029 (contract 1.9.0): the payment dialog's method and OR number. fillPayment chooses GCash and types the
// OR number in small letters (the field shows capitals); recordPayment writes A11Y-PAY-0001 with OR A11Y-OR-0001.
const fillPayment = async (page, reference, receipt, pesos = '500.00') => {
  await openDialog('Record payment')(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Payment method' }).click();
  await page.getByRole('option', { name: 'GCash', exact: true }).click();
  await dialog.getByLabel('Transaction reference').fill(reference);
  await dialog.getByLabel('OR number').pressSequentially(receipt);
  await dialog.getByLabel('Amount in pesos').fill(pesos);
  await dialog.getByRole('button', { name: 'Record payment' }).click();
};
const badOrNumber = page => fillPayment(page, 'A11Y-PAY-BAD', 'or 0001/25');
// ADR0034: a payment on the tenant's own bill, so /payments and its receipt have a row to scan.
const recordOwnPayment = async page => {
  await fillPayment(page, 'A11Y-PAY-0003', 'a11y-or-0003');
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
};
const recordPayment = async page => {
  await fillPayment(page, 'A11Y-PAY-0001', 'a11y-or-0001');
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
};
// ADR0038 (contract 1.18.0): a payment above what is due on BILL-TEN-1205-03 leaves the stay unused credit, so
// the stay page and both statement views show it. It runs after every other scan of that bill.
const overpayForCredit = async page => {
  await fillPayment(page, 'A11Y-PAY-0004', 'a11y-or-0004', '20,000.00');
  await page.getByText('carried forward as credit to the next bill.', { exact: false }).first().waitFor({ timeout: 15000 });
};
const openAccountMenu = async page => {
  await page.locator('header button[aria-haspopup="menu"]').last().click();
  await page.getByRole('menu').waitFor({ timeout: 15000 });
};

// name, role (null = signed out), path, widths, ready text, optional action before the scan.
// Order matters: the condition and perform writes come after the pending checklist scans.
const SCANS = [
  ['upkeep-tenant-list', 'tenant', '/damage-reports', NARROW, 'Your reports'],
  ['upkeep-tenant-filing', 'tenant', '/damage-reports', NARROW, 'Issue category (required)', openDialog('Report damage')],
  ['upkeep-tenant-required', 'tenant', '/damage-reports', NARROW, 'Describe the damage.', async page => {
    await openDialog('Report damage')(page);
    await page.getByRole('dialog').getByLabel('Report code').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Submit report' }).click();
  }],
  ['upkeep-staff-list', 'landlord', '/damage-reports', NARROW, 'REPORT-MOVEOUT-02C'],
  ['upkeep-staff-verify', 'landlord', '/damage-reports/REPORT-MOVEOUT-02C', NARROW, 'Classification', openDialog('Verify damage')],
  ['upkeep-staff-transition', 'landlord', '/damage-reports/REPORT-MOVEOUT-02A', NARROW, 'Confirm the change', openDialog('Mark for repair')],
  ['upkeep-staff-resolution', 'landlord', '/damage-reports/REPORT-MOVEOUT-02A', NARROW, 'Resolution note', openDialog('Close report')],
  ['upkeep-tenant-denied', 'tenant', '/damage-reports/REPORT-MOVEOUT-02C', NARROW, 'Not available'],

  ['sign-in', null, '/sign-in', NARROW, 'Sign in'],
  ['sign-in-error', null, '/sign-in', [1280], 'do not match', async page => {
    await page.getByLabel('Email').fill(ACCOUNTS.landlord);
    await page.getByLabel('Password').fill('not-the-password-for-this');
    await page.getByRole('button', { name: 'Sign in' }).click();
  }],
  ['properties', 'landlord', '/properties', STAFF, 'Synthetic Lintel Property'],
  ['property-detail', 'landlord', '/properties/PROP-001', STAFF, 'U-1205'],
  ['unit-detail', 'landlord', '/units/U-1205', STAFF, 'Rooms and bed spaces'],
  ['occupancy', 'landlord', '/occupancy', STAFF, 'U-2104'],
  // ADR0030 (contract 1.10.0): the dashboard with its billing figures (overdue bills, the latest billing run).
  ['dashboard-billing', 'landlord', '/dashboard', [1280, 1024, 375], 'Latest billing run'],
  ['dashboard-billing-admin', 'admin', '/dashboard', STAFF, 'Latest billing run'],
  ['bills', 'landlord', '/bills', NARROW, 'BILL-TEN-1205-01'],
  ['bills-overdue', 'landlord', '/bills?status=overdue', STAFF, 'BILL-TEN-1205-01'],
  // ADR0030 D12: the past-due bills of one property, as opened from the dashboard.
  ['bills-past-due', 'landlord', '/bills?pastDue=true&propertyCode=PROP-001', [1280, 1024, 375], 'Show every property'],
  ['bill-detail', 'landlord', '/bills/BILL-TEN-1205-04', NARROW, 'Payments on this bill'],
  ['payment-dialog', 'landlord', '/bills/BILL-TEN-1205-04', NARROW, 'Still due on this bill', openDialog('Record payment')],
  ['payment-missing', 'landlord', '/bills/BILL-TEN-1205-04', STAFF, 'Enter', submitEmpty(openDialog('Record payment'), 'Record payment')],
  ['payment-or-refused', 'landlord', '/bills/BILL-TEN-1205-04', NARROW, 'Use only letters, digits and hyphens', badOrNumber],
  ['payment-recorded', 'landlord', '/bills/BILL-TEN-1205-04', STAFF, 'Payment recorded', recordPayment],
  ['bill-payments', 'landlord', '/bills/BILL-TEN-1205-04', NARROW, 'A11Y-OR-0001'],
  ['receipt-80', 'landlord', '/bills/BILL-TEN-1205-04/receipts/A11Y-PAY-0001', NARROW, 'A11Y-OR-0001'],
  ['receipt-a4', 'landlord', '/bills/BILL-TEN-1205-04/receipts/A11Y-PAY-0001?paper=a4', STAFF, 'A11Y-OR-0001'],
  ['print-statement-staff', 'landlord', '/bills/BILL-TEN-1205-04/print', STAFF, 'Billed to'],
  ['bill-final', 'landlord', '/bills/FINAL-CYC-2026-09-TEN-1205-01', STAFF, 'No credit refund'],
  // Stays (ADR0037, contract 1.17.0): read-only list and stay page; the transfer links come from seed-transfer.ts.
  ['stays', 'landlord', '/stays', [1280, 1024, 375], 'TEN-EXTRA-19'],
  ['stays-ended', 'landlord', '/stays?status=ended', NARROW, 'TEN-EXTRA-20'],
  ['stays-all', 'landlord', '/stays?status=all', NARROW, 'TEN-EXTRA-20-T'],
  ['stays-property-admin', 'admin', '/stays?propertyCode=PROP-001', STAFF, 'TEN-EXTRA-19'],
  ['stay-transferred-in', 'landlord', '/stays/TEN-EXTRA-20-T', [1280, 1024, 375], 'Transferred from'],
  ['stay-transferred-out', 'landlord', '/stays/TEN-EXTRA-20', NARROW, 'Transferred to'],
  ['stay-ended-bills', 'landlord', '/stays/TEN-1205-02', [1280, 1024, 375], 'FINAL-CYC-2026-09-TEN-1205-02'],
  ['stay-not-found', 'landlord', '/stays/TEN-NOPE-01', NARROW, 'Stay not found'],
  ['stays-tenant', 'tenant', '/stays', NARROW, 'Not available'],
  ['deposit-under-stays', 'landlord', '/stays/TEN-1205-02/deposit', NARROW, 'Deposit entries'],
  ['inspections', 'landlord', '/inspections', NARROW, 'INSP-OUT-TEN-1205-02'],
  ['inspections-filtered', 'landlord', '/inspections?tenancyCode=TEN-1205-02', STAFF, 'match these filters'],
  ['inspections-empty', 'landlord', '/inspections?assetCode=ASSET-U-9999', STAFF, 'No inspections match'],
  ['inspection-move-in', 'landlord', '/inspections/INSP-IN-TEN-1205-01', STAFF, 'Condition recorded'],
  ['inspection-charged', 'landlord', '/inspections/INSP-OUT-TEN-1205-01', NARROW, 'Charged on the final bill'],
  ['inspection-checklist-move-in', 'landlord', '/inspections/INSP-IN-TEN-1205-07', STAFF, '0 of 1 asset recorded'],
  ['inspection-checklist', 'landlord', INSP, NARROW, '0 of 1 asset recorded'],
  ['condition-dialog', 'landlord', INSP, NARROW, 'A recorded condition cannot be changed', openDialog('Record condition')],
  ['condition-missing', 'landlord', INSP, STAFF, 'Describe the condition', submitEmpty(openDialog('Record condition'), 'Record condition')],
  ['condition-recorded', 'landlord', INSP, STAFF, 'has a recorded condition', recordCondition],
  ['perform-dialog', 'landlord', INSP, NARROW, 'becomes final', openDialog('Mark inspection performed')],
  ['inspection-performed', 'landlord', INSP, STAFF, 'Condition at move-in and move-out', perform],
  ['charge-dialog', 'landlord', INSP, NARROW, 'Damage reports to charge', openDialog('Record damage charge')],
  ['charge-missing', 'landlord', INSP, STAFF, 'Choose at least one damage report', submitEmpty(openDialog('Record damage charge'), 'Record damage charge')],
  // Maintenance (FR-014, ADR0028): read-only on the seeds' SCHED-EXTRA-01 and TASK-EXTRA-01; the dialogs
  // are opened (and New schedule sent empty, refused in the page) but nothing is written.
  ['maintenance-tasks', 'landlord', '/maintenance', NARROW, 'TASK-EXTRA-01'],
  ['maintenance-tasks-all', 'landlord', '/maintenance?show=all', STAFF, 'TASK-EXTRA-01'],
  ['maintenance-complete-dialog', 'landlord', '/maintenance', NARROW, 'reopen it from the task list', openDialog('Complete TASK-EXTRA-01')],
  // ADR0031 D15: the task corrections, opened on the still pending TASK-EXTRA-01 (nothing is sent).
  ['maintenance-edit-due-dialog', 'landlord', '/maintenance', NARROW, 'Only this task moves', openDialog('Edit due date of TASK-EXTRA-01')],
  ['maintenance-cancel-dialog', 'landlord', '/maintenance', NARROW, 'stays on record as cancelled', openDialog('Cancel TASK-EXTRA-01')],
  ['maintenance-cancel-blank', 'landlord', '/maintenance', STAFF, 'Say why the task is cancelled', submitEmpty(openDialog('Cancel TASK-EXTRA-01'), 'Cancel task')],
  ['maintenance-tasks-cancelled', 'landlord', '/maintenance?show=cancelled', STAFF, 'No task is cancelled'],
  ['maintenance-schedules', 'landlord', '/maintenance/schedules', NARROW, 'SCHED-EXTRA-01'],
  ['maintenance-new-dialog', 'landlord', '/maintenance/schedules', NARROW, 'Creating it adds no task', openDialog('New schedule')],
  ['maintenance-new-missing', 'landlord', '/maintenance/schedules', STAFF, 'Choose the asset this schedule is for', submitEmpty(openDialog('New schedule'), 'Create schedule')],
  ['maintenance-edit-dialog', 'landlord', '/maintenance/schedules', NARROW, 'Change a field to save', openDialog('Edit SCHED-EXTRA-01')],
  // The seeds' SCHED-EXTRA-01 already has its task on the next due date, so Generate task shows only
  // after TASK-EXTRA-01 is completed through the dialog (one write, which moves the schedule on).
  ['maintenance-completed', 'landlord', '/maintenance', STAFF, 'Task completed', completeTask],
  ['maintenance-reopen-dialog', 'landlord', '/maintenance?show=done', NARROW, 'returns to pending', openDialog('Reopen TASK-EXTRA-01')],
  ['maintenance-generate-dialog', 'landlord', '/maintenance/schedules', NARROW, "the schedule's next due date", openDialog('Generate task from SCHED-EXTRA-01')],
  ['maintenance-admin', 'admin', '/maintenance/schedules', STAFF, 'SCHED-EXTRA-01'],
  ['account-menu', 'landlord', '/properties', NARROW, 'Synthetic Lintel Property', openAccountMenu],
  ['not-found', 'landlord', '/units/U-9999', STAFF, 'Nothing with that code'],
  ['properties-admin', 'admin', '/properties', STAFF, 'Synthetic Lintel Property'],
  ['inspections-admin', 'admin', '/inspections', STAFF, 'INSP-OUT-TEN-1205-01'],
  ['account-admin', 'admin', '/account', STAFF, 'Every property'],
  ['statements', 'tenant', '/statements', NARROW, 'BILL-TEN-1205-03'],
  ['statement-detail', 'tenant', '/statements/BILL-TEN-1205-03', NARROW, 'Lines and totals'],
  ['statement-not-found', 'tenant', '/statements/BILL-TEN-1205-04', [375], 'Statement not found'],
  ['print-statement-tenant', 'tenant', '/statements/BILL-TEN-1205-03/print', NARROW, 'Billed to'],
  ['account-tenant', 'tenant', '/account', NARROW, 'T-0003'],
  ['account-menu-tenant', 'tenant', '/statements', [375], 'BILL-TEN-1205-03', openAccountMenu],
  ['not-allowed-tenant', 'tenant', '/properties', NARROW, 'Not available'],
  ['inspection-tenant', 'tenant', '/inspections/INSP-OUT-TEN-1205-01', [375], 'Not available'],
  ['maintenance-tenant', 'tenant', '/maintenance', NARROW, 'Not available'],
  // Tenant payments and the acknowledgement receipt (ADR0034, contract 1.14.0). The empty page first; then
  // the landlord records A11Y-PAY-0003 on BILL-TEN-1205-03 (ui.tenant's bill) and the tenant reads it.
  ['tenant-payments-empty', 'tenant', '/payments', NARROW, 'No payments yet'],
  ['payment-recorded-own', 'landlord', '/bills/BILL-TEN-1205-03', STAFF, 'Payment recorded', recordOwnPayment],
  ['tenant-payments', 'tenant', '/payments', [1280, 1024, 375], 'A11Y-OR-0003'],
  ['tenant-receipt-a4', 'tenant', '/payments/BILL-TEN-1205-03/receipts/A11Y-PAY-0003', NARROW, 'A11Y-OR-0003'],
  ['tenant-receipt-80', 'tenant', '/payments/BILL-TEN-1205-03/receipts/A11Y-PAY-0003?paper=80mm', [375], 'A11Y-OR-0003'],
  ['tenant-receipt-other-bill', 'tenant', '/payments/BILL-TEN-1205-04/receipts/A11Y-PAY-0001', [375], 'Receipt not found'],
  ['receipt-staff-own-bill', 'landlord', '/bills/BILL-TEN-1205-03/receipts/A11Y-PAY-0003', STAFF, 'Acknowledgement receipt'],
  // A stay's unused credit (ADR0038, contract 1.18.0): the overpayment first, then the three screens that show it.
  ['payment-over-credit', 'landlord', '/bills/BILL-TEN-1205-03', STAFF, 'carried forward as credit to the next bill.', overpayForCredit],
  ['stay-unused-credit', 'landlord', '/stays/TEN-1205-03', [1280, 1024, 375], 'Overpaid, not yet used'],
  ['bill-unused-credit', 'landlord', '/bills/BILL-TEN-1205-03', NARROW, 'Unused credit on this stay'],
  ['statement-unused-credit', 'tenant', '/statements/BILL-TEN-1205-03', [1280, 1024, 375], 'Unused credit on this stay'],
];

const only = process.env.LINTEL_ONLY ? new RegExp(process.env.LINTEL_ONLY) : null;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', args: ['--no-sandbox'] });
const contexts = {};

async function contextFor(role) {
  if (role === null) return browser.newContext({ reducedMotion: 'reduce' });
  if (contexts[role]) return contexts[role];
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${base}/sign-in`);
  await page.getByLabel('Email').fill(ACCOUNTS[role]);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(url => !url.pathname.startsWith('/sign-in'), { timeout: 15000 });
  await page.close();
  contexts[role] = ctx;
  return ctx;
}

const results = [];
let failing = 0;
for (const [name, role, path, widths, ready, action] of SCANS) {
  if (only && !only.test(name)) continue;
  const ctx = await contextFor(role);
  for (const [i, width] of widths.entries()) {
    const page = await ctx.newPage();
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    await page.goto(`${base}${path}`);
    // A write runs once; the other widths scan the state it left behind.
    if (action && (i === 0 || !['condition-recorded', 'inspection-performed', 'maintenance-completed', 'payment-recorded', 'payment-recorded-own', 'payment-over-credit'].includes(name))) await action(page);
    await page.getByText(ready, { exact: false }).first().waitFor({ timeout: 15000 });
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"]')].some(e => /^Loading/.test(e.textContent ?? '')), null, { timeout: 15000 });
    await page.evaluate(() => document.fonts.ready);
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    const violations = axe.violations.map(v => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map(n => ({ target: n.target.join(' '), summary: n.failureSummary?.split('\n').slice(0, 3).join(' ') })),
    }));
    const blocking = violations.filter(v => FAIL_ON.has(v.impact ?? ''));
    failing += blocking.length;
    results.push({ name, role, width, passes: axe.passes.length, violations });
    console.log(`${blocking.length ? 'FAIL' : 'ok  '} ${name}-${width} ${violations.map(v => `${v.id}(${v.impact}x${v.nodes.length})`).join(' ') || 'no violations'}`);
    await page.close();
  }
}

// Keyboard and focus checks (read-only): skip link, visible focus, dialog and menu focus trap and
// restore, tab keyboard use and reduced motion. Each failure is counted like a serious violation.
const keyboard = [];
async function check(name, fn) {
  if (only && !only.test(name)) return;
  try {
    await fn();
    keyboard.push({ name, ok: true });
    console.log(`ok   keyboard ${name}`);
  } catch (error) {
    keyboard.push({ name, ok: false, error: String(error?.message ?? error) });
    failing += 1;
    console.log(`FAIL keyboard ${name}: ${error?.message ?? error}`);
  }
}
const assert = (cond, message) => {
  if (!cond) throw new Error(message);
};
const active = page =>
  page.evaluate(() => {
    const el = document.activeElement;
    const box = el?.getBoundingClientRect();
    return {
      tag: el?.tagName,
      id: el?.id,
      text: el?.textContent?.trim().slice(0, 60),
      inDialog: !!el?.closest('[role="dialog"]'),
      inMenu: !!el?.closest('[role="menu"]'),
      shadow: el ? getComputedStyle(el).boxShadow : 'none',
      visible: !!box && box.width > 1 && box.height > 1,
    };
  });
async function staffPage(path, width = 1280, reducedMotion = 'reduce') {
  const ctx = await contextFor('landlord');
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion });
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`${base}${path}`);
  await page.locator('main h1').first().waitFor({ timeout: 15000 });
  return page;
}

// ADR0034: a tenant reaches its receipt from /payments by keyboard, and the receipt's back link returns.
await check('tenant-payments-receipt-by-keyboard', async () => {
  const ctx = await contextFor('tenant');
  const page = await ctx.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${base}/payments`);
  const link = page.getByRole('link', { name: 'Receipt for A11Y-PAY-0003' });
  await link.waitFor({ timeout: 15000 });
  await link.focus();
  let a = await active(page);
  assert(a.tag === 'A' && a.shadow !== 'none', `the receipt link has no focus ring: ${JSON.stringify(a)}`);
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/payments/BILL-TEN-1205-03/receipts/A11Y-PAY-0003', { timeout: 15000 });
  await page.getByText('Acknowledgement receipt').first().waitFor({ timeout: 15000 });
  const back = page.getByRole('link', { name: 'Back to payments' });
  await back.focus();
  a = await active(page);
  assert(a.shadow !== 'none', `the back link has no focus ring: ${JSON.stringify(a)}`);
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/payments', { timeout: 15000 });
  await page.close();
});

await check('skip-link-first-and-moves-focus', async () => {
  const page = await staffPage('/properties');
  await page.keyboard.press('Tab');
  let a = await active(page);
  assert(a.text === 'Skip to content' && a.visible, `first Tab stop is ${JSON.stringify(a)}`);
  assert(a.shadow !== 'none', 'skip link has no visible focus ring');
  await page.keyboard.press('Enter');
  a = await active(page);
  assert(a.id === 'main', `Enter on the skip link focused ${JSON.stringify(a)}`);
  await page.close();
});

await check('focus-ring-on-nav-link-and-controls', async () => {
  const page = await staffPage('/properties');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  const a = await active(page);
  assert(a.tag === 'A' && a.shadow !== 'none', `third Tab stop has no focus ring: ${JSON.stringify(a)}`);
  await page.close();
});

await check('dialog-traps-and-restores-focus', async () => {
  const page = await staffPage('/bills/BILL-TEN-1205-04');
  const trigger = page.getByRole('button', { name: 'Record payment' }).first();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ timeout: 15000 });
  let a = await active(page);
  assert(a.inDialog, `focus did not move into the dialog: ${JSON.stringify(a)}`);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
    a = await active(page);
    assert(a.inDialog, `Tab left the open dialog: ${JSON.stringify(a)}`);
    assert(a.shadow !== 'none', `no focus ring inside the dialog on ${JSON.stringify(a)}`);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
  // Radix FocusScope dispatches onUnmountAutoFocus in a setTimeout(0) after detachment.
  await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 5000 }).catch(() => {});
  a = await active(page);
  assert(a.text === 'Record payment' && !a.inDialog, `focus after Escape is ${JSON.stringify(a)}`);
  await page.close();
});

await check('payment-method-select-by-keyboard', async () => {
  const page = await staffPage('/bills/BILL-TEN-1205-04');
  await page.getByRole('button', { name: 'Record payment' }).first().click();
  const dialog = page.getByRole('dialog');
  const select = dialog.getByRole('combobox', { name: 'Payment method' });
  await select.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('listbox').waitFor({ timeout: 15000 });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('listbox').waitFor({ state: 'detached', timeout: 15000 });
  const chosen = (await select.textContent())?.trim();
  assert(chosen && chosen !== 'Choose how the tenant paid', `the method select did not take a keyboard choice: ${chosen}`);
  const a = await active(page);
  assert(a.inDialog && a.shadow !== 'none', `focus after choosing is ${JSON.stringify(a)}`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 15000 });
  await page.close();
});

await check('maintenance-dialog-traps-and-restores-focus', async () => {
  const page = await staffPage('/maintenance/schedules');
  const trigger = page.getByRole('button', { name: 'Edit SCHED-EXTRA-01' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor({ timeout: 15000 });
  let a = await active(page);
  assert(a.inDialog, `focus did not move into the dialog: ${JSON.stringify(a)}`);
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
    a = await active(page);
    assert(a.inDialog && a.shadow !== 'none', `focus left the dialog or lost its ring: ${JSON.stringify(a)}`);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 15000 });
  await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body, null, { timeout: 5000 }).catch(() => {});
  a = await active(page);
  assert(a.text === 'Edit' && !a.inDialog, `focus after Escape is ${JSON.stringify(a)}`);
  await page.close();
});

// ADR0030: the past-due bills link on the dashboard is reachable by Tab with a visible ring and opens the property's past-due list (D12).
await check('dashboard-overdue-link-by-keyboard', async () => {
  const page = await staffPage('/dashboard');
  const link = page.getByRole('link', { name: 'Go to past-due bills' });
  await link.waitFor({ timeout: 15000 });
  let a;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    a = await active(page);
    if (a.text === 'Go to past-due bills') break;
  }
  assert(a.text === 'Go to past-due bills' && a.tag === 'A' && a.shadow !== 'none' && a.visible, `Tab never reached the overdue link with a ring: ${JSON.stringify(a)}`);
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/bills' && url.searchParams.get('pastDue') === 'true' && url.searchParams.get('propertyCode') === 'PROP-001', { timeout: 15000 });
  await page.close();
});

await check('menu-opens-by-keyboard-and-restores-focus', async () => {
  const page = await staffPage('/properties', 375);
  const trigger = page.locator('header button[aria-haspopup="menu"]').last();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menu').waitFor({ timeout: 15000 });
  let a = await active(page);
  assert(a.inMenu, `focus did not move into the menu: ${JSON.stringify(a)}`);
  await page.keyboard.press('ArrowDown');
  a = await active(page);
  assert(a.inMenu, `ArrowDown left the menu: ${JSON.stringify(a)}`);
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 15000 });
  a = await active(page);
  assert(!a.inMenu && (await trigger.evaluate(el => el === document.activeElement)), `focus after Escape is ${JSON.stringify(a)}`);
  await page.close();
});

await check('bill-tabs-by-keyboard', async () => {
  const page = await staffPage('/bills');
  await page.getByRole('tab', { name: 'All' }).focus();
  await page.keyboard.press('ArrowRight');
  // Radix moves roving focus in a setTimeout, so Enter pressed at once can land on
  // the old tab on a slow runner. Wait until the arrow key has moved focus.
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'tab' && document.activeElement.textContent?.trim() === 'Past due, any balance', null, { timeout: 15000 });
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'tab' && document.activeElement.textContent?.trim() === 'Past due, no payments', null, { timeout: 15000 });
  await page.keyboard.press('Enter');
  // A client-side navigation fires no load event; wait for the address instead.
  await page.waitForFunction(() => location.search === '?status=overdue', null, { timeout: 15000 });
  // The address changes before React re-renders the panel; give the panel the same
  // wait, then assert on what it says (a timeout falls through to the assert).
  await page
    .waitForFunction(() => (document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby') ?? '').endsWith('trigger-overdue'), null, { timeout: 15000 })
    .catch(() => {});
  const panel = await page.getByRole('tabpanel').getAttribute('aria-labelledby');
  assert(panel?.endsWith('trigger-overdue'), `tab panel is labelled by ${panel}`);
  await page.close();
});

await check('reduced-motion-stops-dialog-animation', async () => {
  const durationOf = async reducedMotion => {
    const page = await staffPage('/bills/BILL-TEN-1205-04', 1280, reducedMotion);
    await page.getByRole('button', { name: 'Record payment' }).first().click();
    const d = await page.getByRole('dialog').evaluate(el => parseFloat(getComputedStyle(el).animationDuration));
    await page.close();
    return d;
  };
  const reduced = await durationOf('reduce');
  const full = await durationOf('no-preference');
  assert(reduced <= 0.001, `dialog animates for ${reduced}s under prefers-reduced-motion`);
  assert(full > 0 && full <= 0.2, `dialog animation is ${full}s without the preference (expected up to 0.2s)`);
});

// Issue #140: exercise new writes on the disposable fixture database only.
// A new tenant report is independent of the earlier inspection and billing scans.
await check('upkeep-filing-and-repair-lifecycle', async () => {
  const code = `REPORT-A11Y-${Date.now()}`;
  const tenant = await (await contextFor('tenant')).newPage();
  const staff = await (await contextFor('landlord')).newPage();
  async function select(page, name, option) {
    await page.getByRole('dialog').getByRole('combobox', { name }).click();
    const choices = page.getByRole('option');
    if (option) await choices.filter({ hasText: option }).first().click();
    else await choices.first().click();
  }
  async function submit(page, name) {
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name, exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 15000 });
  }
  async function scanDialog(page, name) {
    await page.getByRole('dialog').waitFor();
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"]')].some(e => /^Loading/.test(e.textContent ?? '')));
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    const violations = axe.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map(n => ({ target: n.target.join(' '), summary: n.failureSummary })) }));
    results.push({ name, role: 'landlord', width: 375, passes: axe.passes.length, violations });
    failing += violations.filter(v => FAIL_ON.has(v.impact ?? '')).length;
  }
  try {
    await tenant.setViewportSize({ width: 375, height: 812 });
    await tenant.goto(`${base}/damage-reports`);
    await openDialog('Report damage')(tenant);
    const form = tenant.getByRole('dialog');
    await form.getByLabel('Report code').fill(code);
    await select(tenant, 'Issue category (required)');
    await form.getByLabel('Description', { exact: true }).fill('Synthetic accessibility repair lifecycle');
    await submit(tenant, 'Submit report');
    await tenant.getByText(code, { exact: true }).first().waitFor({ timeout: 15000 });
    await staff.setViewportSize({ width: 375, height: 812 });
    await staff.goto(`${base}/damage-reports/${code}`);
    await openDialog('Verify damage')(staff);
    await submit(staff, 'Verify damage');
    // The seeded tenant T-0003 occupies this bed in 001_core1205.sql.
    await staff.goto(`${base}/units/U-1205`);
    const row = staff.getByRole('row').filter({ has: staff.getByRole('cell', { name: 'U-1205-BR1-B3', exact: true }) });
    await row.getByRole('button', { name: /^Restrict / }).click();
    await scanDialog(staff, 'upkeep-restrict-dialog');
    await select(staff, 'Damage report (required)', code);
    await staff.getByRole('dialog').getByLabel('Reason').fill('Synthetic restriction');
    await submit(staff, 'Restrict space');
    await staff.goto(`${base}/damage-reports/${code}`);
    await openDialog('Mark for repair')(staff);
    await submit(staff, 'Mark for repair');
    await openDialog('Record repair')(staff);
    await scanDialog(staff, 'upkeep-repair-dialog');
    const repair = staff.getByRole('dialog');
    await repair.getByLabel('Repair action').fill('Synthetic repair completed');
    await repair.getByLabel('Cost (PHP)').fill('125.50');
    await repair.getByLabel('Completion date and time (Manila)').fill('2026-10-01T10:00');
    await submit(staff, 'Record repair');
    await staff.getByText('Synthetic repair completed', { exact: true }).waitFor();
    await openDialog('Mark repaired')(staff);
    await submit(staff, 'Mark repaired');
    await openDialog('Close report')(staff);
    await submit(staff, 'Close report');
    await staff.getByText('Closed', { exact: true }).first().waitFor();
    await staff.goto(`${base}/units/U-1205`);
    await row.getByRole('button', { name: /^Clear restriction for / }).click();
    await scanDialog(staff, 'upkeep-clear-dialog');
    await select(staff, 'Damage report (required)', code);
    await staff.getByRole('dialog').getByLabel('Reason').fill('Synthetic clearance after completed repair');
    await submit(staff, 'Clear restriction');
    await row.getByRole('button', { name: /^Restrict / }).waitFor();
  } finally {
    await tenant.close();
    await staff.close();
  }
});

await browser.close();
writeFileSync(join(out, 'a11y.json'), JSON.stringify({ scans: results, keyboard }, null, 2) + '\n');
const scans = results.length;
const byImpact = results.flatMap(r => r.violations).reduce((acc, v) => ({ ...acc, [v.impact]: (acc[v.impact] ?? 0) + 1 }), {});
console.log(JSON.stringify({ scans, keyboard_checks: keyboard.length, failing, rules_by_impact: byImpact }));
if (failing) {
  console.error(`${failing} serious or critical axe violation(s) or keyboard failure(s); see ${join(out, 'a11y.json')}`);
  process.exit(1);
}

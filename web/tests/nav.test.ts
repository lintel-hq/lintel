// Role-aware navigation (role-visibility.md, NFR-USE-004).
import { describe, expect, it } from 'vitest';
import { homeFor, navFor, sectionOf } from '../src/shell/nav';

describe('TC-FR-008-WEB-01 navigation by role', () => {
  it('gives tenants their statements and no staff sections', () => {
    expect(navFor('tenant').map(i => i.to)).toEqual(['/statements', '/payments', '/damage-reports']);
    expect(homeFor('tenant')).toBe('/statements');
  });
  it('gives landlords and admins the dashboard, Ledger space, bill, inspection and maintenance sections', () => {
    for (const role of ['admin', 'landlord'] as const) {
      expect(navFor(role).map(i => i.to)).toEqual(['/dashboard', '/properties', '/occupancy', '/stays', '/bills', '/inspections', '/maintenance', '/damage-reports']);
      expect(homeFor(role)).toBe('/dashboard');
    }
  });
  it('TC-FR-016-WEB-02 lands staff on the dashboard and keeps it out of the tenant navigation', () => {
    expect(navFor('tenant').some(i => i.to === '/dashboard')).toBe(false);
    expect(sectionOf(navFor('landlord'), '/dashboard')?.label).toBe('Dashboard');
  });
  it('TC-FR-007-WEB-07 marks Stays active on a stay deposit page (ADR0037 D8)', () => {
    expect(sectionOf(navFor('landlord'), '/stays/TEN-1205-02/deposit')?.label).toBe('Stays');
    expect(sectionOf(navFor('admin'), '/stays/TEN-1205-02')?.label).toBe('Stays');
    expect(sectionOf(navFor('landlord'), '/stays')?.label).toBe('Stays');
    expect(sectionOf(navFor('landlord'), '/bills/BILL-TEN-1205-04')?.label).toBe('Bills');
    expect(navFor('tenant').some(i => i.to === '/stays')).toBe(false);
  });
  it('marks Properties active on a unit page', () => {
    expect(sectionOf(navFor('landlord'), '/units/U-1205')?.label).toBe('Properties');
    expect(sectionOf(navFor('landlord'), '/unitsX')).toBeUndefined();
  });
  it('TC-FR-018-WEB-04 keeps Inspections out of the tenant navigation and marks it active on an inspection page', () => {
    expect(navFor('tenant').some(i => i.to === '/inspections')).toBe(false);
    expect(sectionOf(navFor('admin'), '/inspections/INSP-OUT-TEN-1205-01')?.label).toBe('Inspections');
  });
  it('TC-FR-014-WEB-06 keeps Maintenance out of the tenant navigation and marks it active on the schedules page', () => {
    expect(navFor('tenant').some(i => i.to === '/maintenance')).toBe(false);
    expect(sectionOf(navFor('landlord'), '/maintenance/schedules')?.label).toBe('Maintenance');
    expect(sectionOf(navFor('admin'), '/maintenance')?.label).toBe('Maintenance');
  });
  it('TC-FR-003-WEB-10 gives a tenant its Payments section (ADR0034), active on a receipt; staff keep payments on the bill', () => {
    expect(sectionOf(navFor('tenant'), '/payments')?.label).toBe('Payments');
    expect(sectionOf(navFor('tenant'), '/payments/BILL-1/receipts/REF-1')?.label).toBe('Payments');
    for (const role of ['admin', 'landlord'] as const) expect(navFor(role).some(i => i.to === '/payments')).toBe(false);
  });
});

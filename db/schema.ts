import { sql } from 'drizzle-orm';
import { pgTable, pgView, bigint, bigserial, integer, smallint, boolean, text, uuid, date, timestamp, numeric, jsonb, customType, primaryKey, unique, foreignKey, check, uniqueIndex, index } from 'drizzle-orm/pg-core';

// SQL migrations are authoritative. Exclusions, triggers and privileges remain hand SQL.
// ADR0039 / 023-025 add the private ledger writer, stable ancestry and configuration
// locks without changing the mirrored fields. Both SQL-owned constraint triggers
// (transfer pairing and reversal offsets) are checked by scripts/check-schema.ts.
// ADR0040 / 026 limits rule UPDATE to PATCH columns and refuses DELETE before locks.
const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const daterange = customType<{ data: string }>({ dataType: () => 'daterange' });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const property = pgTable('property', {
  property_id: bigint('property_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  property_code: text('property_code').notNull(),
  property_name: text('property_name').notNull(),
  address_line: text('address_line').notNull(),
  city: text('city').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_property', columns: [t.property_id] }),
  unique('uq_property_code').on(t.property_code),
]);

export const rental_unit = pgTable('rental_unit', {
  unit_id: bigint('unit_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  property_id: bigint('property_id', { mode: 'bigint' }).notNull(),
  unit_code: text('unit_code').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_rental_unit', columns: [t.unit_id] }),
  unique('uq_rental_unit_code').on(t.unit_code),
  foreignKey({ name: 'fk_rental_unit_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  index('ix_rental_unit_property_id').on(t.property_id),
]);

export const room = pgTable('room', {
  room_id: bigint('room_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }).notNull(),
  room_code: text('room_code').notNull(),
  room_label: text('room_label').notNull(),
  room_kind: text('room_kind').notNull(),
  capacity: smallint('capacity').notNull(),
  has_ac: boolean('has_ac').notNull().default(sql.raw("false")),
  restriction_state: text('restriction_state').notNull().default(sql.raw("'clear'")),
  restricted_at: timestamp('restricted_at', { withTimezone: true, mode: 'string' }),
  restriction_reason: text('restriction_reason'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_room', columns: [t.room_id] }),
  unique('uq_room_code').on(t.room_code),
  foreignKey({ name: 'fk_room_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  unique('uq_room_unit_label').on(t.unit_id, t.room_label),
  check('ck_room_kind', sql.raw("room_kind IN ('studio','bedroom')")),
  check('ck_room_capacity', sql.raw("capacity >= 1")),
  check('ck_room_restriction_state', sql.raw("restriction_state IN ('clear','restricted')")),
  check('ck_room_restriction_triple', sql.raw("(restriction_state='clear' AND restricted_at IS NULL AND restriction_reason IS NULL) OR (restriction_state='restricted' AND restricted_at IS NOT NULL AND restriction_reason IS NOT NULL AND length(btrim(restriction_reason))>0)")),
  index('ix_room_unit_id').on(t.unit_id),
]);

export const bed_space = pgTable('bed_space', {
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  room_id: bigint('room_id', { mode: 'bigint' }).notNull(),
  space_code: text('space_code').notNull(),
  space_label: text('space_label').notNull(),
  restriction_state: text('restriction_state').notNull().default(sql.raw("'clear'")),
  restricted_at: timestamp('restricted_at', { withTimezone: true, mode: 'string' }),
  restriction_reason: text('restriction_reason'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_bed_space', columns: [t.bed_space_id] }),
  unique('uq_bed_space_code').on(t.space_code),
  foreignKey({ name: 'fk_bed_space_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  unique('uq_bed_space_room_label').on(t.room_id, t.space_label),
  check('ck_bed_space_restriction_state', sql.raw("restriction_state IN ('clear','restricted')")),
  check('ck_bed_space_restriction_triple', sql.raw("(restriction_state='clear' AND restricted_at IS NULL AND restriction_reason IS NULL) OR (restriction_state='restricted' AND restricted_at IS NOT NULL AND restriction_reason IS NOT NULL AND length(btrim(restriction_reason))>0)")),
  index('ix_bed_space_room_id').on(t.room_id),
]);

export const tenant = pgTable('tenant', {
  tenant_id: bigint('tenant_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  registration_property_id: bigint('registration_property_id', { mode: 'bigint' }).notNull(),
  tenant_code: text('tenant_code').notNull(),
  full_name: text('full_name').notNull(),
  contact_phone: text('contact_phone'),
  contact_email: text('contact_email'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_tenant', columns: [t.tenant_id] }),
  unique('uq_tenant_code').on(t.tenant_code),
  uniqueIndex('uq_tenant_email').on(t.contact_email).where(sql.raw('contact_email IS NOT NULL')),
  foreignKey({ name: 'fk_tenant_registration_property', columns: [t.registration_property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
]);

export const rental_rate = pgTable('rental_rate', {
  rate_id: bigint('rate_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  rate_code: text('rate_code').notNull(),
  property_id: bigint('property_id', { mode: 'bigint' }).notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }),
  room_id: bigint('room_id', { mode: 'bigint' }),
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }),
  monthly_rent: numeric('monthly_rent', { precision: 12, scale: 2 }).notNull(),
  is_active: boolean('is_active').notNull().default(sql.raw("true")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_rental_rate', columns: [t.rate_id] }),
  foreignKey({ name: 'fk_rental_rate_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_rental_rate_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_rental_rate_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_rental_rate_bed_space', columns: [t.bed_space_id], foreignColumns: [bed_space.bed_space_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_rental_rate_amount', sql.raw("(monthly_rent >= 0) AND monthly_rent<>'NaN'::numeric")),
  check('ck_rental_rate_one_level', sql.raw("num_nonnulls(unit_id,room_id,bed_space_id)=1")),
  unique('uq_rental_rate_code').on(t.rate_code),
]);

export const tenancy = pgTable('tenancy', {
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  tenancy_code: text('tenancy_code').notNull(),
  tenant_id: bigint('tenant_id', { mode: 'bigint' }).notNull(),
  rate_id: bigint('rate_id', { mode: 'bigint' }).notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }),
  room_id: bigint('room_id', { mode: 'bigint' }),
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }),
  stay: daterange('stay').notNull(),
  status: text('status').notNull().default(sql.raw("'active'")),
  deposit_amount: numeric('deposit_amount', { precision: 12, scale: 2 }).notNull().default(sql.raw("0")),
  expected_move_out: date('expected_move_out', { mode: 'string' }),
  closed_at: timestamp('closed_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_tenancy', columns: [t.tenancy_id] }),
  unique('uq_tenancy_code').on(t.tenancy_code),
  foreignKey({ name: 'fk_tenancy_tenant', columns: [t.tenant_id], foreignColumns: [tenant.tenant_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_tenancy_rate', columns: [t.rate_id], foreignColumns: [rental_rate.rate_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_tenancy_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_tenancy_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_tenancy_bed_space', columns: [t.bed_space_id], foreignColumns: [bed_space.bed_space_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_tenancy_one_level', sql.raw("num_nonnulls(unit_id,room_id,bed_space_id)=1")),
  check('ck_tenancy_stay_bounds', sql.raw("lower(stay) IS NOT NULL AND NOT isempty(stay)")),
  check('ck_tenancy_status', sql.raw("status IN ('active','ended','cancelled')")),
  check('ck_tenancy_deposit', sql.raw("(deposit_amount >= 0) AND deposit_amount<>'NaN'::numeric")),
  // ex_no_overlap_bed: GiST exclusion supplied by migration003, unsupported by this mirror.
  // ex_no_overlap_room: GiST exclusion supplied by migration003, unsupported by this mirror.
  // ex_no_overlap_unit: GiST exclusion supplied by migration003, unsupported by this mirror.
  index('ix_tenancy_tenant_id_status').on(t.tenant_id,t.status),
  index('ix_tenancy_room_id').on(t.room_id),
  index('ix_tenancy_bed_space_id').on(t.bed_space_id),
]);

export const billing_cycle = pgTable('billing_cycle', {
  cycle_id: bigint('cycle_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  property_id: bigint('property_id', { mode: 'bigint' }).notNull(),
  cycle_code: text('cycle_code').notNull(),
  period_start: date('period_start', { mode: 'string' }).notNull(),
  period_end: date('period_end', { mode: 'string' }).notNull(),
  billing_date: date('billing_date', { mode: 'string' }).notNull(),
  due_date: date('due_date', { mode: 'string' }).notNull(),
  status: text('status').notNull().default(sql.raw("'open'")),
  run_idempotency_key: text('run_idempotency_key'),
  posted_at: timestamp('posted_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  reversal_reason: text('reversal_reason'),
  reversed_by: uuid('reversed_by'),
  reversed_at: timestamp('reversed_at', { withTimezone: true, mode: 'string' }),
}, t => [
  primaryKey({ name: 'pk_billing_cycle', columns: [t.cycle_id] }),
  unique('uq_billing_cycle_code').on(t.cycle_code),
  unique('uq_billing_cycle_property_period').on(t.property_id, t.period_start),
  unique('uq_billing_cycle_run_key').on(t.run_idempotency_key),
  foreignKey({ name: 'fk_billing_cycle_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_billing_cycle_reversed_by', columns: [t.reversed_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_billing_cycle_period', sql.raw("period_start < period_end")),
  check('ck_billing_cycle_due', sql.raw("due_date >= billing_date")),
  check('ck_billing_cycle_status', sql.raw("status = ANY (ARRAY['open'::text, 'posted'::text, 'reversed'::text])")),
  check('ck_billing_cycle_reversal_state', sql.raw("((status <> 'reversed'::text) AND (reversal_reason IS NULL) AND (reversed_by IS NULL) AND (reversed_at IS NULL)) OR ((status = 'reversed'::text) AND (reversal_reason IS NOT NULL) AND (length(btrim(reversal_reason)) > 0) AND (reversed_by IS NOT NULL) AND (reversed_at IS NOT NULL))")),
]);

export const bill = pgTable('bill', {
  bill_id: bigint('bill_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  bill_number: text('bill_number').notNull(),
  cycle_id: bigint('cycle_id', { mode: 'bigint' }).notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  kind: text('kind').notNull().default(sql.raw("'regular'")),
  issue_date: date('issue_date', { mode: 'string' }).notNull(),
  due_date: date('due_date', { mode: 'string' }).notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_bill', columns: [t.bill_id] }),
  unique('uq_bill_number').on(t.bill_number),
  unique('uq_bill_cycle_tenancy_kind').on(t.cycle_id, t.tenancy_id, t.kind),
  foreignKey({ name: 'fk_bill_cycle', columns: [t.cycle_id], foreignColumns: [billing_cycle.cycle_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_bill_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_bill_kind', sql.raw("kind IN ('regular','final')")),
  index('ix_bill_tenancy_id').on(t.tenancy_id),
]);

export const bill_item = pgTable('bill_item', {
  item_id: bigint('item_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  bill_id: bigint('bill_id', { mode: 'bigint' }).notNull(),
  item_key: text('item_key').notNull(),
  kind: text('kind').notNull(),
  description: text('description').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  allocation_id: bigint('allocation_id', { mode: 'bigint' }),
  verified_charge_id: bigint('verified_charge_id', { mode: 'bigint' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_bill_item', columns: [t.item_id] }),
  unique('uq_bill_item_key').on(t.bill_id, t.item_key),
  foreignKey({ name: 'fk_bill_item_bill', columns: [t.bill_id], foreignColumns: [bill.bill_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_bill_item_allocation', columns: [t.allocation_id], foreignColumns: [utility_allocation.allocation_id] }).onDelete('restrict').onUpdate('cascade'),
  unique('uq_bill_item_verified_charge').on(t.verified_charge_id),
  foreignKey({ name: 'fk_bill_item_verified_charge', columns: [t.verified_charge_id], foreignColumns: [verified_charge.verified_charge_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_bill_item_kind', sql.raw("kind IN ('rent','utility','damage','adjustment')")),
  check('ck_bill_item_amount', sql.raw("(amount <> 0 AND (kind='adjustment' OR amount>0)) AND amount<>'NaN'::numeric")),
  check('ck_bill_item_allocation_kind', sql.raw("(allocation_id IS NOT NULL)=(kind='utility')")),
  check('ck_bill_item_damage_source', sql.raw("(kind='damage')=(verified_charge_id IS NOT NULL)")),
  unique('uq_bill_item_allocation').on(t.allocation_id),
]);

export const utility_charge = pgTable('utility_charge', {
  charge_id: bigint('charge_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  charge_code: text('charge_code').notNull(),
  cycle_id: bigint('cycle_id', { mode: 'bigint' }).notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }).notNull(),
  room_id: bigint('room_id', { mode: 'bigint' }),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }),
  scope: text('scope').notNull(),
  utility_type: text('utility_type').notNull(),
  description: text('description').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  created_by: uuid('created_by'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_utility_charge', columns: [t.charge_id] }),
  unique('uq_utility_charge_code').on(t.charge_code),
  foreignKey({ name: 'fk_utility_charge_cycle', columns: [t.cycle_id], foreignColumns: [billing_cycle.cycle_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_utility_charge_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_utility_charge_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_utility_charge_created_by', columns: [t.created_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_utility_charge_scope', sql.raw("scope IN ('unit','room','individual')")),
  check('ck_utility_charge_room_iff', sql.raw("(room_id IS NOT NULL)=(scope='room')")),
  check('ck_utility_charge_type', sql.raw("utility_type IN ('electricity','water','internet','aircon','other')")),
  check('ck_utility_charge_amount', sql.raw("(amount > 0) AND amount<>'NaN'::numeric")),
  foreignKey({ name: 'fk_utility_charge_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_utility_charge_individual_target', sql.raw("(scope='individual')=(tenancy_id IS NOT NULL)")),
  index('ix_utility_charge_cycle_id').on(t.cycle_id),
]);

export const allocation_rule = pgTable('allocation_rule', {
  rule_id: bigint('rule_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  rule_code: text('rule_code').notNull(),
  rule_name: text('rule_name').notNull(),
  property_id: bigint('property_id', { mode: 'bigint' }).notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }),
  scope: text('scope').notNull(),
  method: text('method').notNull(),
  utility_type: text('utility_type'),
  params: jsonb('params').notNull().default(sql.raw("'{}'")),
  is_active: boolean('is_active').notNull().default(sql.raw("true")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_allocation_rule', columns: [t.rule_id] }),
  foreignKey({ name: 'fk_allocation_rule_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_allocation_rule_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_allocation_rule_method', sql.raw("method IN ('included','equal','room_based','occupancy_day','fixed')")),
  check('ck_allocation_rule_room_based', sql.raw("method<>'room_based' OR scope='room'")),
  unique('uq_allocation_rule_code').on(t.rule_code),
]);

export const utility_allocation = pgTable('utility_allocation', {
  allocation_id: bigint('allocation_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  charge_id: bigint('charge_id', { mode: 'bigint' }).notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  allocation_rule_id: bigint('allocation_rule_id', { mode: 'bigint' }).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  occupant_count: integer('occupant_count'),
  days_present: integer('days_present'),
  days_total: integer('days_total'),
  fixed_amount: numeric('fixed_amount', { precision: 12, scale: 2 }),
  fixed_pct: numeric('fixed_pct', { precision: 5, scale: 2 }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_utility_allocation', columns: [t.allocation_id] }),
  unique('uq_utility_allocation_charge_tenancy').on(t.charge_id, t.tenancy_id),
  foreignKey({ name: 'fk_utility_allocation_charge', columns: [t.charge_id], foreignColumns: [utility_charge.charge_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_utility_allocation_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_utility_allocation_rule', columns: [t.allocation_rule_id], foreignColumns: [allocation_rule.rule_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_utility_allocation_amount', sql.raw("(amount >= 0) AND amount<>'NaN'::numeric")),
  check('ck_utility_allocation_occupants', sql.raw("occupant_count IS NULL OR occupant_count>0")),
  check('ck_utility_allocation_fixed_pct', sql.raw("fixed_pct IS NULL OR fixed_pct BETWEEN 0 AND 100")),
  index('ix_utility_allocation_tenancy_id').on(t.tenancy_id),
]);

export const payment = pgTable('payment', {
  payment_id: bigint('payment_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  bill_id: bigint('bill_id', { mode: 'bigint' }).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  transaction_reference: text('transaction_reference').notNull(),
  paid_at: timestamp('paid_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  official_receipt_number: text('official_receipt_number'),
  payment_method: text('payment_method'),
  credit_forwarded_amount: numeric('credit_forwarded_amount', { precision: 12, scale: 2 }).notNull().default(sql.raw("0.00")),
}, t => [
  primaryKey({ name: 'pk_payment', columns: [t.payment_id] }),
  unique('uq_payment_transaction_reference').on(t.transaction_reference),
  foreignKey({ name: 'fk_payment_bill', columns: [t.bill_id], foreignColumns: [bill.bill_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_payment_amount', sql.raw("(amount > 0) AND amount<>'NaN'::numeric")),
  index('ix_payment_bill_id').on(t.bill_id),
  check('ck_payment_official_receipt_number', sql.raw("(official_receipt_number IS NULL) OR (official_receipt_number ~ '^[0-9A-Z][0-9A-Z-]{0,19}$'::text)")),
  check('ck_payment_method', sql.raw("(payment_method IS NULL) OR (payment_method = ANY (ARRAY['cash'::text, 'gcash'::text, 'maya'::text, 'bank_transfer'::text, 'check'::text, 'other'::text]))")),
  check('ck_payment_credit_forwarded', sql.raw("((credit_forwarded_amount >= (0)::numeric) AND (credit_forwarded_amount <= amount) AND (credit_forwarded_amount <> 'NaN'::numeric))")),
  index('ix_payment_official_receipt_number').on(t.official_receipt_number),
]);

export const deposit_settlement = pgTable('deposit_settlement', {
  settlement_id: bigint('settlement_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  bill_id: bigint('bill_id', { mode: 'bigint' }),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull().default(sql.raw("'open'")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_deposit_settlement', columns: [t.settlement_id] }),
  foreignKey({ name: 'fk_deposit_settlement_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_deposit_settlement_bill', columns: [t.bill_id], foreignColumns: [bill.bill_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_deposit_settlement_kind', sql.raw("kind IN ('deposit_hold','deposit_apply','settlement','refund')")),
  check('ck_deposit_settlement_status', sql.raw("status IN ('open','settled')")),
  check('ck_deposit_settlement_amount', sql.raw("(amount>=0 AND ((kind='settlement' AND amount=0) OR (kind<>'settlement' AND amount>0))) AND amount<>'NaN'::numeric")),
  index('ix_deposit_settlement_tenancy_id').on(t.tenancy_id),
  index('ix_deposit_settlement_bill_id').on(t.bill_id).where(sql.raw('bill_id IS NOT NULL')),
]);

export const occupancy_history = pgTable('occupancy_history', {
  history_id: bigint('history_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }),
  event: text('event').notNull(),
  space_snapshot: jsonb('space_snapshot').notNull(),
  recorded_at: timestamp('recorded_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_occupancy_history', columns: [t.history_id] }),
  foreignKey({ name: 'fk_occupancy_history_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_occupancy_history_event', sql.raw("event IN ('assign','transfer_out','transfer_in','move_out','restrict','clear')")),
  check('ck_occupancy_history_tenancy_scope', sql.raw("event IN ('restrict','clear') OR tenancy_id IS NOT NULL")),
  index('ix_occupancy_history_tenancy_id_recorded_at').on(t.tenancy_id,t.recorded_at),
]);

export const property_asset = pgTable('property_asset', {
  asset_id: bigint('asset_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  asset_code: text('asset_code').notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }).notNull(),
  room_id: bigint('room_id', { mode: 'bigint' }),
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }),
  retired_at: timestamp('retired_at', { withTimezone: true, mode: 'string' }),
  asset_type: text('asset_type').notNull(),
  description: text('description').notNull(),
  installed_at: date('installed_at', { mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_property_asset', columns: [t.asset_id] }),
  unique('uq_property_asset_code').on(t.asset_code),
  foreignKey({ name: 'fk_property_asset_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_property_asset_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_property_asset_type', sql.raw("asset_type IN ('bed','cabinet','door','window','aircon','light','outlet','refrigerator','table','sink','other')")),
  foreignKey({ name: 'fk_property_asset_bed_space', columns: [t.bed_space_id], foreignColumns: [bed_space.bed_space_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_property_asset_bed_scope', sql.raw("bed_space_id IS NULL OR room_id IS NOT NULL")),
  index('ix_property_asset_unit_id_room_id').on(t.unit_id,t.room_id),
]);

export const issue_category = pgTable('issue_category', {
  issue_category_id: bigint('issue_category_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  category_code: text('category_code').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_issue_category', columns: [t.issue_category_id] }),
  unique('uq_issue_category_code').on(t.category_code),
]);

export const inspection = pgTable('inspection', {
  inspection_id: bigint('inspection_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  inspection_code: text('inspection_code').notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull().default(sql.raw("'pending'")),
  requested_at: timestamp('requested_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  performed_at: timestamp('performed_at', { withTimezone: true, mode: 'string' }),
  performed_by: uuid('performed_by'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_inspection', columns: [t.inspection_id] }),
  unique('uq_inspection_code').on(t.inspection_code),
  foreignKey({ name: 'fk_inspection_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_inspection_performed_by', columns: [t.performed_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_inspection_kind', sql.raw("kind IN ('move_in','move_out')")),
  check('ck_inspection_status', sql.raw("status IN ('pending','performed')")),
  unique('uq_inspection_tenancy_kind').on(t.tenancy_id, t.kind),
  check('ck_inspection_performed', sql.raw("(status='performed' AND performed_at IS NOT NULL AND performed_by IS NOT NULL) OR (status='pending' AND performed_at IS NULL AND performed_by IS NULL)")),
  index('ix_inspection_tenancy_id').on(t.tenancy_id),
]);

export const condition_record = pgTable('condition_record', {
  condition_id: bigint('condition_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  condition_code: text('condition_code').notNull(),
  asset_id: bigint('asset_id', { mode: 'bigint' }).notNull(),
  inspection_id: bigint('inspection_id', { mode: 'bigint' }),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }),
  condition_state: text('condition_state').notNull(),
  notes: text('notes'),
  attachment_refs: text('attachment_refs').array().notNull().default(sql.raw("'{}'")),
  recorded_by: uuid('recorded_by'),
  recorded_at: timestamp('recorded_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_condition_record', columns: [t.condition_id] }),
  foreignKey({ name: 'fk_condition_record_asset', columns: [t.asset_id], foreignColumns: [property_asset.asset_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_condition_record_inspection', columns: [t.inspection_id], foreignColumns: [inspection.inspection_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_condition_record_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_condition_record_recorded_by', columns: [t.recorded_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_condition_record_inspection_tenancy', sql.raw("inspection_id IS NULL OR tenancy_id IS NOT NULL")),
  unique('uq_condition_record_code').on(t.condition_code),
  index('ix_condition_record_asset_id_recorded_at').on(t.asset_id,t.recorded_at),
]);

export const damage_report = pgTable('damage_report', {
  report_id: bigint('report_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  report_code: text('report_code').notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }).notNull(),
  room_id: bigint('room_id', { mode: 'bigint' }),
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }),
  inspection_id: bigint('inspection_id', { mode: 'bigint' }),
  baseline_condition_id: bigint('baseline_condition_id', { mode: 'bigint' }),
  attachment_refs: text('attachment_refs').array().notNull().default(sql.raw("'{}'")),
  asset_id: bigint('asset_id', { mode: 'bigint' }),
  issue_category_id: bigint('issue_category_id', { mode: 'bigint' }).notNull(),
  classification: text('classification').notNull().default(sql.raw("'undetermined'")),
  description: text('description').notNull(),
  status: text('status').notNull().default(sql.raw("'REPORTED'")),
  reported_by: uuid('reported_by'),
  reported_at: timestamp('reported_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  verified_by: uuid('verified_by'),
  verified_at: timestamp('verified_at', { withTimezone: true, mode: 'string' }),
  resolution_note: text('resolution_note'),
  resolved_by: uuid('resolved_by'),
  resolved_at: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_damage_report', columns: [t.report_id] }),
  unique('uq_damage_report_code').on(t.report_code),
  foreignKey({ name: 'fk_damage_report_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_asset', columns: [t.asset_id], foreignColumns: [property_asset.asset_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_category', columns: [t.issue_category_id], foreignColumns: [issue_category.issue_category_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_reported_by', columns: [t.reported_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_verified_by', columns: [t.verified_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_damage_report_classification', sql.raw("classification IN ('normal_wear','existing_damage','tenant_caused','undetermined')")),
  check('ck_damage_report_status', sql.raw("status IN ('REPORTED','VERIFIED','FOR_REPAIR','REPAIRED','CLOSED')")),
  foreignKey({ name: 'fk_damage_report_bed_space', columns: [t.bed_space_id], foreignColumns: [bed_space.bed_space_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_inspection', columns: [t.inspection_id], foreignColumns: [inspection.inspection_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_baseline_condition', columns: [t.baseline_condition_id], foreignColumns: [condition_record.condition_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_damage_report_resolved_by', columns: [t.resolved_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_damage_report_baseline', sql.raw("classification<>'existing_damage' OR baseline_condition_id IS NOT NULL")),
  check('ck_damage_report_tenant_cause', sql.raw("classification<>'tenant_caused' OR tenancy_id IS NOT NULL")),
  check('ck_damage_report_resolution', sql.raw("(resolution_note IS NULL AND resolved_by IS NULL AND resolved_at IS NULL) OR (resolution_note IS NOT NULL AND length(btrim(resolution_note))>0 AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)")),
  index('ix_damage_report_asset_id_issue_category_id_reported_at').on(t.asset_id,t.issue_category_id,t.reported_at),
  index('ix_damage_report_baseline_condition_id').on(t.baseline_condition_id).where(sql.raw('baseline_condition_id IS NOT NULL')),
  index('ix_damage_report_inspection_id_tenancy_id').on(t.inspection_id,t.tenancy_id),
]);

export const verified_charge = pgTable('verified_charge', {
  verified_charge_id: bigint('verified_charge_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  inspection_id: bigint('inspection_id', { mode: 'bigint' }).notNull(),
  report_id: bigint('report_id', { mode: 'bigint' }),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  classification_snapshot: text('classification_snapshot').notNull(),
  verified_by: uuid('verified_by').notNull(),
  verified_at: timestamp('verified_at', { withTimezone: true, mode: 'string' }).notNull(),
  state: text('state').notNull().default(sql.raw("'ready'")),
  evidence_refs: text('evidence_refs').array().notNull().default(sql.raw("'{}'")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_verified_charge', columns: [t.verified_charge_id] }),
  unique('uq_verified_charge_inspection_tenancy').on(t.inspection_id, t.tenancy_id),
  foreignKey({ name: 'fk_verified_charge_inspection', columns: [t.inspection_id], foreignColumns: [inspection.inspection_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_verified_charge_report', columns: [t.report_id], foreignColumns: [damage_report.report_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_verified_charge_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_verified_charge_verified_by', columns: [t.verified_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_verified_charge_amount', sql.raw("(amount > 0) AND amount<>'NaN'::numeric")),
  check('ck_verified_charge_classification', sql.raw("classification_snapshot='tenant_caused'")),
  check('ck_verified_charge_state', sql.raw("state IN ('ready','billed')")),
]);

export const verified_charge_report = pgTable('verified_charge_report', {
  verified_charge_id: bigint('verified_charge_id', { mode: 'bigint' }).notNull(),
  report_id: bigint('report_id', { mode: 'bigint' }).notNull(),
  position: integer('position').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_verified_charge_report', columns: [t.verified_charge_id, t.report_id] }),
  unique('uq_verified_charge_report_position').on(t.verified_charge_id, t.position),
  foreignKey({ name: 'fk_verified_charge_report_charge', columns: [t.verified_charge_id], foreignColumns: [verified_charge.verified_charge_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_verified_charge_report_report', columns: [t.report_id], foreignColumns: [damage_report.report_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_verified_charge_report_position', sql.raw("position >= 1")),
  index('ix_verified_charge_report_report_id').on(t.report_id),
]);

export const maintenance_schedule = pgTable('maintenance_schedule', {
  schedule_id: bigint('schedule_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  schedule_code: text('schedule_code').notNull(),
  asset_id: bigint('asset_id', { mode: 'bigint' }).notNull(),
  interval_days: integer('interval_days').notNull(),
  next_due_date: date('next_due_date', { mode: 'string' }).notNull(),
  is_active: boolean('is_active').notNull().default(sql.raw("true")),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_maintenance_schedule', columns: [t.schedule_id] }),
  foreignKey({ name: 'fk_maintenance_schedule_asset', columns: [t.asset_id], foreignColumns: [property_asset.asset_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_maintenance_schedule_interval', sql.raw("interval_days>0")),
  unique('uq_maintenance_schedule_code').on(t.schedule_code),
  index('ix_maintenance_schedule_asset_id').on(t.asset_id),
]);

export const upkeep_task = pgTable('upkeep_task', {
  task_id: bigint('task_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  task_type: text('task_type').notNull(),
  task_code: text('task_code').notNull(),
  unit_id: bigint('unit_id', { mode: 'bigint' }).notNull(),
  room_id: bigint('room_id', { mode: 'bigint' }),
  bed_space_id: bigint('bed_space_id', { mode: 'bigint' }),
  asset_id: bigint('asset_id', { mode: 'bigint' }),
  report_id: bigint('report_id', { mode: 'bigint' }),
  schedule_id: bigint('schedule_id', { mode: 'bigint' }),
  action_description: text('action_description').notNull(),
  cost: numeric('cost', { precision: 12, scale: 2 }).notNull().default(sql.raw("0.00")),
  due_date: date('due_date', { mode: 'string' }),
  status: text('status').notNull().default('pending'),
  completed_at: timestamp('completed_at', { withTimezone: true, mode: 'string' }),
  recorded_by: uuid('recorded_by'),
  cancelled_at: timestamp('cancelled_at', { withTimezone: true, mode: 'string' }),
  cancel_reason: text('cancel_reason'),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_upkeep_task', columns: [t.task_id] }),
  unique('uq_upkeep_task_code').on(t.task_code),
  foreignKey({ name: 'fk_upkeep_task_unit', columns: [t.unit_id], foreignColumns: [rental_unit.unit_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_room', columns: [t.room_id], foreignColumns: [room.room_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_bed_space', columns: [t.bed_space_id], foreignColumns: [bed_space.bed_space_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_asset', columns: [t.asset_id], foreignColumns: [property_asset.asset_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_report', columns: [t.report_id], foreignColumns: [damage_report.report_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_schedule', columns: [t.schedule_id], foreignColumns: [maintenance_schedule.schedule_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_upkeep_task_recorded_by', columns: [t.recorded_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_upkeep_task_type', sql.raw("task_type = ANY (ARRAY['routine_maintenance'::text, 'damage_repair'::text])")),
  check('ck_upkeep_task_status', sql.raw("status = ANY (ARRAY['pending'::text, 'done'::text, 'cancelled'::text])")),
  check('ck_upkeep_task_cost', sql.raw("(cost >= (0)::numeric) AND (cost <> 'NaN'::numeric)")),
  check('ck_upkeep_task_action_description', sql.raw("length(btrim(action_description)) > 0")),
  check('ck_upkeep_task_type_invariants', sql.raw("((task_type = 'routine_maintenance'::text) AND (asset_id IS NOT NULL) AND (due_date IS NOT NULL) AND (report_id IS NULL)) OR ((task_type = 'damage_repair'::text) AND (report_id IS NOT NULL) AND (schedule_id IS NULL))")),
  check('ck_upkeep_task_cancel', sql.raw("((status <> 'cancelled'::text) AND (cancelled_at IS NULL) AND (cancel_reason IS NULL)) OR ((status = 'cancelled'::text) AND (cancelled_at IS NOT NULL) AND (cancel_reason IS NOT NULL) AND (length(btrim(cancel_reason)) > 0))")),
  check('ck_upkeep_task_completion', sql.raw("((status = 'done'::text) AND (completed_at IS NOT NULL)) OR ((status <> 'done'::text) AND (completed_at IS NULL))")),
  index('ix_upkeep_task_due_date').on(t.due_date).where(sql.raw("status = 'pending'::text")),
  index('ix_upkeep_task_report_id').on(t.report_id).where(sql.raw("report_id IS NOT NULL")),
  index('ix_upkeep_task_asset_id').on(t.asset_id).where(sql.raw("asset_id IS NOT NULL")),
  uniqueIndex('uq_upkeep_task_schedule_due').on(t.schedule_id, t.due_date).where(sql.raw("schedule_id IS NOT NULL")),
  index('ix_upkeep_task_unit_room').on(t.unit_id, t.room_id),
]);

export const app_user = pgTable('app_user', {
  id: uuid('id').notNull(),
  email: citext('email').notNull(),
  password_hash: text('password_hash').notNull(),
  role: text('role').notNull(),
  tenant_id: bigint('tenant_id', { mode: 'bigint' }),
  status: text('status').notNull().default(sql.raw("'active'")),
  failed_login_count: integer('failed_login_count').notNull().default(sql.raw("0")),
  locked_until: timestamp('locked_until', { withTimezone: true, mode: 'string' }),
  last_login_at: timestamp('last_login_at', { withTimezone: true, mode: 'string' }),
  reset_token_hash: text('reset_token_hash'),
  reset_expires_at: timestamp('reset_expires_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  updated_at: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  full_name: text('full_name'),
}, t => [
  primaryKey({ name: 'pk_app_user', columns: [t.id] }),
  unique('uq_app_user_email').on(t.email),
  foreignKey({ name: 'fk_app_user_tenant', columns: [t.tenant_id], foreignColumns: [tenant.tenant_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_app_user_role', sql.raw("role IN ('landlord','admin','tenant')")),
  check('ck_app_user_tenant_scope', sql.raw("((role <> 'tenant'::text) AND (tenant_id IS NULL)) OR ((role = 'tenant'::text) AND ((tenant_id IS NOT NULL) OR (status = 'disabled'::text)))")),
  check('ck_app_user_status', sql.raw("status IN ('active','disabled')")),
  check('ck_app_user_full_name', sql.raw("(full_name IS NULL) OR (length(btrim(full_name)) > 0)")),
]);

export const user_property_access = pgTable('user_property_access', {
  user_id: uuid('user_id').notNull(),
  property_id: bigint('property_id', { mode: 'bigint' }).notNull(),
  granted_by: uuid('granted_by'),
  granted_at: timestamp('granted_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_user_property_access', columns: [t.user_id, t.property_id] }),
  foreignKey({ name: 'fk_user_property_access_user', columns: [t.user_id], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_user_property_access_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_user_property_access_granted_by', columns: [t.granted_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
]);

export const sessions = pgTable('sessions', {
  id: uuid('id').notNull(),
  token_hash: bytea('token_hash').notNull(),
  csrf_token_hash: bytea('csrf_token_hash').notNull(),
  user_id: uuid('user_id').notNull(),
  role: text('role').notNull(),
  scope: jsonb('scope').notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  last_seen_at: timestamp('last_seen_at', { withTimezone: true, mode: 'string' }),
  idle_expires_at: timestamp('idle_expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  expires_at: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
  rotated_from: uuid('rotated_from'),
  revoked_at: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
  revoke_reason: text('revoke_reason'),
  user_agent: text('user_agent'),
  ip_hash: text('ip_hash'),
}, t => [
  primaryKey({ name: 'pk_sessions', columns: [t.id] }),
  unique('uq_sessions_token_hash').on(t.token_hash),
  foreignKey({ name: 'fk_sessions_user', columns: [t.user_id], foreignColumns: [app_user.id] }).onDelete('cascade').onUpdate('cascade'),
  index('ix_sessions_expires_at').on(t.expires_at),
  index('ix_sessions_user_id').on(t.user_id).where(sql.raw('revoked_at IS NULL')),
]);

export const outbox = pgTable('outbox', {
  outbox_id: bigint('outbox_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  aggregate: text('aggregate').notNull(),
  topic: text('topic').notNull(),
  event_key: text('event_key').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull().default(sql.raw("'pending'")),
  attempts: integer('attempts').notNull().default(sql.raw("0")),
  next_attempt_at: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  sent_at: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_outbox', columns: [t.outbox_id] }),
  unique('uq_outbox_event_key').on(t.event_key),
  check('ck_outbox_topic', sql.raw("topic='reminder'")),
  check('ck_outbox_status', sql.raw("status IN ('pending','sent','failed','dead')")),
  index('ix_outbox_status_next_attempt_at').on(t.status,t.next_attempt_at),
]);

export const audit_log = pgTable('audit_log', {
  id: bigserial('id', { mode: 'bigint' }).notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  actor_type: text('actor_type').notNull(),
  actor_id: text('actor_id'),
  actor_role: text('actor_role'),
  session_id: uuid('session_id'),
  action: text('action').notNull(),
  target_type: text('target_type'),
  target_id: text('target_id'),
  property_id: bigint('property_id', { mode: 'bigint' }),
  before_row: jsonb('before_row'),
  after_row: jsonb('after_row'),
  ip_hash: text('ip_hash'),
  meta: jsonb('meta').notNull().default(sql.raw("'{}'")),
}, t => [
  primaryKey({ name: 'pk_audit_log', columns: [t.id] }),
  foreignKey({ name: 'fk_audit_log_property', columns: [t.property_id], foreignColumns: [property.property_id] }).onDelete('restrict').onUpdate('cascade'),
  uniqueIndex('uq_audit_domain_idempotency').on(t.actor_id, sql.raw("(meta->'idempotency'->>'route')"), sql.raw("(meta->'idempotency'->>'key_hash')")).where(sql.raw("meta ? 'idempotency'")),
  index('ix_audit_log_created_at').on(t.created_at),
  index('ix_audit_log_target_type_target_id').on(t.target_type,t.target_id),
  index('ix_audit_log_actor_type_actor_id').on(t.actor_type,t.actor_id),
  index('ix_audit_log_property_id').on(t.property_id),
]);

export const credit_use = pgTable('credit_use', {
  use_id: bigint('use_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  payment_id: bigint('payment_id', { mode: 'bigint' }).notNull(),
  use_kind: text('use_kind').notNull(),
  bill_id: bigint('bill_id', { mode: 'bigint' }),
  refund_id: bigint('refund_id', { mode: 'bigint' }),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
}, t => [
  primaryKey({ name: 'pk_credit_use', columns: [t.use_id] }),
  foreignKey({ name: 'fk_credit_use_payment', columns: [t.payment_id], foreignColumns: [payment.payment_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_credit_use_bill', columns: [t.bill_id], foreignColumns: [bill.bill_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_credit_use_refund', columns: [t.refund_id], foreignColumns: [credit_refund.refund_id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_credit_use_amount', sql.raw("(amount > (0)::numeric) AND (amount <> 'NaN'::numeric)")),
  check('ck_credit_use_kind', sql.raw("use_kind = ANY (ARRAY['bill_apply'::text, 'refund_part'::text])")),
  check('ck_credit_use_polymorphic', sql.raw("((use_kind = 'bill_apply'::text) AND (bill_id IS NOT NULL) AND (refund_id IS NULL)) OR ((use_kind = 'refund_part'::text) AND (refund_id IS NOT NULL) AND (bill_id IS NULL))")),
  index('ix_credit_use_payment_id').on(t.payment_id),
  index('ix_credit_use_bill_id').on(t.bill_id).where(sql.raw("bill_id IS NOT NULL")),
  index('ix_credit_use_refund_id').on(t.refund_id).where(sql.raw("refund_id IS NOT NULL")),
  uniqueIndex('uq_credit_use_refund_payment').on(t.refund_id, t.payment_id).where(sql.raw("use_kind = 'refund_part'::text")),
]);

export const credit_refund = pgTable('credit_refund', {
  refund_id: bigint('refund_id', { mode: 'bigint' }).generatedByDefaultAsIdentity().notNull(),
  refund_code: text('refund_code').notNull(),
  tenancy_id: bigint('tenancy_id', { mode: 'bigint' }).notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  created_at: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql.raw("now()")),
  status: text('status').notNull().default(sql.raw("'owed'")),
  transaction_reference: text('transaction_reference'),
  paid_at: timestamp('paid_at', { withTimezone: true, mode: 'string' }),
  payout_recorded_by: uuid('payout_recorded_by'),
}, t => [
  primaryKey({ name: 'pk_credit_refund', columns: [t.refund_id] }),
  unique('uq_credit_refund_code').on(t.refund_code),
  foreignKey({ name: 'fk_credit_refund_tenancy', columns: [t.tenancy_id], foreignColumns: [tenancy.tenancy_id] }).onDelete('restrict').onUpdate('cascade'),
  foreignKey({ name: 'fk_credit_refund_payout_recorded_by', columns: [t.payout_recorded_by], foreignColumns: [app_user.id] }).onDelete('restrict').onUpdate('cascade'),
  check('ck_credit_refund_amount', sql.raw("amount > 0 AND amount<>'NaN'::numeric")),
  check('ck_credit_refund_status', sql.raw("status IN ('owed','paid')")),
  check('ck_credit_refund_payout_state', sql.raw("((status = 'owed'::text) AND (transaction_reference IS NULL) AND (paid_at IS NULL) AND (payout_recorded_by IS NULL)) OR ((status = 'paid'::text) AND (transaction_reference IS NOT NULL) AND (length(btrim(transaction_reference)) > 0) AND (paid_at IS NOT NULL) AND (payout_recorded_by IS NOT NULL))")),
  uniqueIndex('uq_credit_refund_tx_ref').on(t.transaction_reference).where(sql.raw("transaction_reference IS NOT NULL")),
  index('ix_credit_refund_owed').on(t.status).where(sql.raw("status = 'owed'::text")),
  index('ix_credit_refund_tenancy_id').on(t.tenancy_id),
]);

export const v_bill_paid = pgView('v_bill_paid', {
  bill_id: bigint('bill_id', {mode:'bigint'}), bill_number:text('bill_number'),cycle_id:bigint('cycle_id',{mode:'bigint'}),
  tenancy_id:bigint('tenancy_id',{mode:'bigint'}),kind:text('kind'),issue_date:date('issue_date',{mode:'string'}),due_date:date('due_date',{mode:'string'}),
  billed:numeric('billed'),paid:numeric('paid'),deposit_applied:numeric('deposit_applied'),balance:numeric('balance'),status:text('status'),
  credit_applied:numeric('credit_applied'),credit_forwarded:numeric('credit_forwarded'),
}).existing();
export const v_tenant_balance = pgView('v_tenant_balance', {tenancy_id:bigint('tenancy_id',{mode:'bigint'}),billed:numeric('billed'),paid:numeric('paid'),deposit_applied:numeric('deposit_applied'),balance:numeric('balance')}).existing();
export const v_repair_history = pgView('v_repair_history', {repair_id:bigint('repair_id',{mode:'bigint'}),report_id:bigint('report_id',{mode:'bigint'}),asset_id:bigint('asset_id',{mode:'bigint'}),asset_code:text('asset_code'),report_code:text('report_code'),action:text('action'),cost:numeric('cost',{precision:12,scale:2}),repaired_at:timestamp('repaired_at',{withTimezone:true,mode:'string'}),recorded_by:uuid('recorded_by'),created_at:timestamp('created_at',{withTimezone:true,mode:'string'})}).existing();
export const v_credit_refund = pgView('v_credit_refund', {refund_id:bigint('refund_id',{mode:'bigint'}),refund_code:text('refund_code'),tenancy_id:bigint('tenancy_id',{mode:'bigint'}),amount:numeric('amount',{precision:12,scale:2}),created_at:timestamp('created_at',{withTimezone:true,mode:'string'}),status:text('status'),transaction_reference:text('transaction_reference'),paid_at:timestamp('paid_at',{withTimezone:true,mode:'string'}),recorded_by:uuid('recorded_by')}).existing();

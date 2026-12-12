-- Test Stripe webhook event-ID idempotency table, material_access_grants unique deduplication,
-- and manual bank_transfer fulfillment via p_payment_id (migration 20261005100000).
begin;

select plan(10);

-- 1) Verify stripe_webhook_events table exists with RLS enabled and zero grants for anon/authenticated
select has_table('public', 'stripe_webhook_events', 'stripe_webhook_events table exists');

select ok(
  (select relrowsecurity from pg_class where oid = 'public.stripe_webhook_events'::regclass),
  'RLS is enabled on stripe_webhook_events'
);

select ok(
  not exists (
    select 1 from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) priv
    where has_table_privilege('anon', 'public.stripe_webhook_events', priv)
       or has_table_privilege('authenticated', 'public.stripe_webhook_events', priv)
  ),
  'anon and authenticated have no table privileges on stripe_webhook_events'
);

-- 2) Verify partial unique index exists on material_access_grants
select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'material_access_grants'
      and indexname = 'idx_material_access_grants_source_unique'
  ),
  'idx_material_access_grants_source_unique exists on material_access_grants'
);

-- 3) Setup parent + child, course, enrollment, and pure bank_transfer payment (NULL Stripe IDs)
insert into public."user" (id, name, email, account_type)
values ('pgtap-parent-26', 'Parent 26', 'parent26@example.com', 'parent_solo');

insert into public."user" (id, name, email, account_type, parent_id)
values ('pgtap-child-26', 'Child 26', 'child26@example.com', 'child', 'pgtap-parent-26');

with ins_kurs as (
  insert into public.intensivwoche_kurse (
    name, fach, beschreibung, start_datum, end_datum, uhrzeit, ort,
    preis, max_teilnehmer, klassenstufen, lehrer, ist_aktiv
  ) values (
    'pgTAP Bank-Transfer Kurs 6. Klasse', 'mathematik', 'Manual Fulfillment & Idempotency Test',
    '2026-10-12', '2026-10-16', '09:00-12:00', 'Zürich HB',
    650.00, 12, ARRAY['6. Klasse']::text[], 'Test Lehrer', true
  )
  returning id
),
ins_anm as (
  insert into public.intensivwoche_anmeldungen (
    kurs_id, child_firstname, child_lastname, child_class_level, child_gender,
    parent_email, parent_phone, status, beneficiary_user_id
  )
  select id, 'Child', 'TwentySix', '6. Klasse', 'm', 'parent26@example.com', '+41791234568', 'eingegangen', 'pgtap-child-26'
  from ins_kurs
  returning id
),
ins_pay as (
  insert into public.payments (
    anmeldung_id, user_id, stripe_checkout_session_id, stripe_payment_intent_id,
    amount_rappen, currency, status, payment_method_types
  )
  select id, 'pgtap-parent-26', null, null, 65000, 'chf', 'pending', ARRAY['bank_transfer']::text[]
  from ins_anm
  returning id, anmeldung_id
)
select
  set_config('pgtap.pay_26', id::text, true),
  set_config('pgtap.anm_26', anmeldung_id::text, true)
from ins_pay;

-- 4) Manual admin confirmation of pure bank_transfer (both Stripe IDs NULL) via p_payment_id
select public.process_stripe_payment_update(
  null,
  null,
  'succeeded',
  '{"flagged_by": "admin_dashboard"}'::jsonb,
  current_setting('pgtap.pay_26')::uuid
);

select is(
  (select status from public.payments where id = current_setting('pgtap.pay_26')::uuid),
  'succeeded',
  'manual bank_transfer confirmation via p_payment_id sets payment status to succeeded'
);

select is(
  (select status from public.intensivwoche_anmeldungen where id = current_setting('pgtap.anm_26')::uuid),
  'confirmed',
  'manual bank_transfer confirmation via p_payment_id confirms linked course enrollment'
);

select is(
  (select count(*)::int from public.material_access_grants
    where source_kind = 'course_booking'
      and source_id = current_setting('pgtap.anm_26')::uuid
      and user_id = 'pgtap-child-26'
      and status = 'active'),
  1,
  'manual bank_transfer confirmation provisions active material access grant for beneficiary'
);

-- 5) Call process_stripe_payment_update(succeeded) a SECOND time: must stay idempotent (still 1 grant row)
select public.process_stripe_payment_update(
  null,
  null,
  'succeeded',
  '{"duplicate_delivery": true}'::jsonb,
  current_setting('pgtap.pay_26')::uuid
);

select is(
  (select count(*)::int from public.material_access_grants
    where source_kind = 'course_booking'
      and source_id = current_setting('pgtap.anm_26')::uuid
      and user_id = 'pgtap-child-26'),
  1,
  'repeated succeeded call is idempotent and does not create duplicate material_access_grants rows'
);

-- 6) Refund revokes the grant, and re-confirming reactivates the same single row cleanly
select public.process_stripe_payment_update(
  null,
  null,
  'refunded',
  '{"reason": "test_refund"}'::jsonb,
  current_setting('pgtap.pay_26')::uuid
);

select public.process_stripe_payment_update(
  null,
  null,
  'succeeded',
  '{"reason": "re_paid"}'::jsonb,
  current_setting('pgtap.pay_26')::uuid
);

select is(
  (select status from public.material_access_grants
    where source_kind = 'course_booking'
      and source_id = current_setting('pgtap.anm_26')::uuid
      and user_id = 'pgtap-child-26'),
  'active',
  're-payment after refund reactivates existing material_access_grants row'
);

select is(
  (select count(*)::int from public.material_access_grants
    where source_kind = 'course_booking'
      and source_id = current_setting('pgtap.anm_26')::uuid
      and user_id = 'pgtap-child-26'),
  1,
  'reactivation updates the existing row in place without duplicates'
);

select * from finish();

rollback;

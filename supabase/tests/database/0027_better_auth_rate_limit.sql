-- Test Better Auth database-backed rate-limit table schema, uniqueness, index,
-- RLS enforcement, and zero privileges for anon/authenticated (migration 20261006100000, NF01).
begin;

select plan(10);

-- 1) Verify public."rateLimit" table exists
select has_table('public', 'rateLimit', 'public."rateLimit" table exists');

-- 2) Verify exact column types required by Better Auth Kysely/PostgreSQL adapter
select col_type_is('public', 'rateLimit', 'id', 'text', 'rateLimit.id is text');
select col_type_is('public', 'rateLimit', 'key', 'text', 'rateLimit.key is text');
select col_type_is('public', 'rateLimit', 'count', 'integer', 'rateLimit.count is integer');
select col_type_is('public', 'rateLimit', 'lastRequest', 'bigint', 'rateLimit."lastRequest" is bigint');

-- 3) Verify RLS is enabled
select ok(
  (select relrowsecurity from pg_class where oid = 'public."rateLimit"'::regclass),
  'RLS is enabled on public."rateLimit"'
);

-- 4) Verify anon and authenticated have zero direct table privileges
select ok(
  not exists (
    select 1 from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) priv
    where has_table_privilege('anon', 'public."rateLimit"', priv)
       or has_table_privilege('authenticated', 'public."rateLimit"', priv)
  ),
  'anon and authenticated have no table privileges on public."rateLimit"'
);

-- 5) Verify lastRequest pruning index exists
select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'rateLimit'
      and indexname = 'idx_rate_limit_last_request'
  ),
  'idx_rate_limit_last_request index exists on public."rateLimit"'
);

-- 6) Verify CRUD + unique key enforcement works as expected for Better Auth
insert into public."rateLimit" (id, key, count, "lastRequest")
values ('rl-test-1', '203.0.113.10|/sign-in/email', 1, 1785850000000);

select is(
  (select count from public."rateLimit" where key = '203.0.113.10|/sign-in/email'),
  1,
  'can insert and read rate-limit bucket row'
);

select throws_ok(
  $$insert into public."rateLimit" (id, key, count, "lastRequest")
    values ('rl-test-2', '203.0.113.10|/sign-in/email', 1, 1785850001000)$$,
  '23505',
  null,
  'duplicate key violates unique constraint on public."rateLimit"(key)'
);

select * from finish();

rollback;

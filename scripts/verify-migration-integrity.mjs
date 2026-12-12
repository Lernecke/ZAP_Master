#!/usr/bin/env node
// Verifiziert nach der Datenmigration (Auth.js/profiles -> BetterAuth public."user" + Payment-Schema):
// 1) Benutzeranzahlen (auth.users vs. public."user")
// 2) Vollstaendige Konsolidierung (public.profiles existiert nicht mehr)
// 3) Referenzielle Integritaet aller migrierten Fremdschluessel auf public."user"(id)
//    (intensivwoche_anmeldungen, student_essays, payments, material_access_grants,
//     session, account, passkey, user.parent_id).
//
// Laeuft ausschliesslich gegen die lokale Supabase-Instanz (Loopback-Zwang).
// Nutzung: node scripts/verify-migration-integrity.mjs

import pg from 'pg'
import { getLocalSupabaseStatus } from './lib/local-supabase.mjs'

const { Client } = pg

const status = getLocalSupabaseStatus()
const dbUrl = new URL(status.DB_URL)

if (dbUrl.hostname !== '127.0.0.1' && dbUrl.hostname !== 'localhost') {
  console.error(
    `Abbruch: DB_URL ("${status.DB_URL}") ist keine lokale Loopback-Adresse. Dieses Skript darf nur gegen die lokale Supabase-Instanz laufen.`
  )
  process.exit(1)
}

const client = new Client({ connectionString: status.DB_URL })

try {
  await client.connect()

  // 1) Konsolidierungs-Check: public.profiles darf nicht mehr existieren
  const profilesCheck = await client.query(`
    SELECT to_regclass('public.profiles') IS NOT NULL AS profiles_exists
  `)
  const profilesExists = Boolean(profilesCheck.rows[0]?.profiles_exists)

  // 2) User-Zaehlungen & referenzielle Integritaet aller migrierten user_id-Referenzen
  const metricsRes = await client.query(`
    SELECT 'auth_users_count' AS metric, count(*)::bigint AS value FROM auth.users
    UNION ALL
    SELECT 'public_user_count', count(*)::bigint FROM public."user"
    UNION ALL
    SELECT 'orphan_anmeldungen_beneficiary', count(*)::bigint
      FROM public.intensivwoche_anmeldungen a
     WHERE a.beneficiary_user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = a.beneficiary_user_id)
    UNION ALL
    SELECT 'orphan_essays_student', count(*)::bigint
      FROM public.student_essays e
     WHERE NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = e.student_id)
    UNION ALL
    SELECT 'orphan_essays_reviewer', count(*)::bigint
      FROM public.student_essays e
     WHERE e.reviewed_by IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = e.reviewed_by)
    UNION ALL
    SELECT 'orphan_payments_user', count(*)::bigint
      FROM public.payments p
     WHERE p.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = p.user_id)
    UNION ALL
    SELECT 'orphan_material_grants_user', count(*)::bigint
      FROM public.material_access_grants g
     WHERE NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = g.user_id)
    UNION ALL
    SELECT 'orphan_sessions_user', count(*)::bigint
      FROM public."session" s
     WHERE NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = s."userId")
    UNION ALL
    SELECT 'orphan_accounts_user', count(*)::bigint
      FROM public."account" acc
     WHERE NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = acc."userId")
    UNION ALL
    SELECT 'orphan_passkeys_user', count(*)::bigint
      FROM public."passkey" pk
     WHERE NOT EXISTS (SELECT 1 FROM public."user" u WHERE u.id = pk."userId")
    UNION ALL
    SELECT 'orphan_user_parent', count(*)::bigint
      FROM public."user" c
     WHERE c.parent_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public."user" p WHERE p.id = c.parent_id)
  `)

  console.log('=== Migrations- & Integritaetspruefung ===')
  console.log(`public.profiles entfernt: ${!profilesExists ? 'JA (OK)' : 'NEIN (FEHLER)'}`)
  for (const row of metricsRes.rows) {
    console.log(`  ${row.metric}: ${row.value}`)
  }

  const failures = []
  if (profilesExists) {
    failures.push('Tabelle public.profiles existiert noch (Konsolidierung unvollstaendig).')
  }

  for (const row of metricsRes.rows) {
    if (row.metric.startsWith('orphan_') && Number(row.value) > 0) {
      failures.push(`Referenzielle Integritaet verletzt: ${row.metric} = ${row.value}`)
    }
  }

  if (failures.length > 0) {
    console.error('\nFEHLGESCHLAGEN:')
    for (const f of failures) console.error(`  - ${f}`)
    process.exit(1)
  }

  console.log('\nBESTANDEN: Alle User-Referenzen sind integer (0 Waisen) und public.profiles ist konsolidiert.')
} finally {
  await client.end()
}

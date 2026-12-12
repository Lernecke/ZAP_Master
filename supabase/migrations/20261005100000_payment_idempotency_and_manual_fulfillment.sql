-- Migration: 20261005100000_payment_idempotency_and_manual_fulfillment.sql
-- Description:
--   1. Add public.stripe_webhook_events table for Stripe event-ID idempotency (NF05).
--   2. Add partial unique index on public.material_access_grants so ON CONFLICT DO UPDATE
--      prevents duplicate grants on repeated webhook deliveries (NF05).
--   3. Extend public.process_stripe_payment_update with optional p_payment_id UUID DEFAULT NULL
--      so manual admin confirmation of bank_transfer payments (which have NULL Stripe IDs)
--      executes the exact same atomic fulfillment & material provisioning RPC (FA13).

-- 1. Dedicated Stripe Webhook Event-ID deduplication table (NF05)
CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.stripe_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stripe_webhook_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.stripe_webhook_events TO service_role;

COMMENT ON TABLE public.stripe_webhook_events IS
  'Idempotency deduplication log for processed Stripe webhook event IDs (NF05). RLS enabled without user policies; accessible only via service_role.';

-- 2. Partial unique index on material_access_grants to make course_booking grant provisioning idempotent
DELETE FROM public.material_access_grants a
USING public.material_access_grants b
WHERE a.source_id IS NOT NULL
  AND a.user_id = b.user_id
  AND a.area_id = b.area_id
  AND a.source_kind = b.source_kind
  AND a.source_id = b.source_id
  AND a.ctid > b.ctid;

CREATE UNIQUE INDEX IF NOT EXISTS idx_material_access_grants_source_unique
  ON public.material_access_grants (user_id, area_id, source_kind, source_id)
  WHERE source_id IS NOT NULL;

-- 3. Recreate process_stripe_payment_update with optional p_payment_id (backwards-compatible 4-arg calls)
DROP FUNCTION IF EXISTS public.process_stripe_payment_update(TEXT, TEXT, TEXT, JSONB);

CREATE FUNCTION public.process_stripe_payment_update(
    p_checkout_session_id TEXT,
    p_payment_intent_id TEXT,
    p_status TEXT,
    p_metadata JSONB DEFAULT NULL,
    p_payment_id UUID DEFAULT NULL
)
RETURNS TABLE (
    payment_id UUID,
    anmeldung_id UUID,
    new_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    v_payment_id UUID;
    v_anmeldung_id UUID;
    v_beneficiary_id TEXT;
    v_kurs_id BIGINT;
    v_klassenstufen TEXT[];
    v_area_key TEXT;
    v_area_id BIGINT;
BEGIN
    -- Locate existing payment by internal payment_id (manual bank transfer), checkout session, or payment intent
    SELECT p.id, p.anmeldung_id INTO v_payment_id, v_anmeldung_id
    FROM public.payments p
    WHERE (p_payment_id IS NOT NULL AND p.id = p_payment_id)
       OR (p_checkout_session_id IS NOT NULL AND p.stripe_checkout_session_id = p_checkout_session_id)
       OR (p_payment_intent_id IS NOT NULL AND p.stripe_payment_intent_id = p_payment_intent_id)
    LIMIT 1
    FOR UPDATE;

    IF v_payment_id IS NOT NULL THEN
        UPDATE public.payments
        SET
            status = p_status,
            stripe_payment_intent_id = COALESCE(p_payment_intent_id, stripe_payment_intent_id),
            metadata = CASE
                WHEN p_metadata IS NOT NULL THEN COALESCE(metadata, '{}'::jsonb) || p_metadata
                ELSE metadata
            END,
            updated_at = now()
        WHERE id = v_payment_id;
    END IF;

    -- Handle refunds and failures: update enrollment state and revoke active course_booking grants
    IF (p_status = 'failed' OR p_status = 'refunded') AND v_anmeldung_id IS NOT NULL THEN
        UPDATE public.intensivwoche_anmeldungen
        SET
            status = CASE WHEN p_status = 'refunded' THEN 'payment_outstanding' ELSE 'payment_failed' END
        WHERE id = v_anmeldung_id;

        UPDATE public.material_access_grants
        SET
            status = 'revoked',
            revoked_at = now()
        WHERE source_kind = 'course_booking'
          AND source_id = v_anmeldung_id
          AND status = 'active';
    END IF;

    -- Handle succeeded payments: confirm enrollment and idempotently provision/reactivate material access
    IF p_status = 'succeeded' AND v_anmeldung_id IS NOT NULL THEN
        v_beneficiary_id := NULLIF(TRIM(p_metadata->>'beneficiary_user_id'), '');

        UPDATE public.intensivwoche_anmeldungen
        SET
            status = 'confirmed',
            paid_at = COALESCE(paid_at, now()),
            beneficiary_user_id = COALESCE(v_beneficiary_id, beneficiary_user_id)
        WHERE id = v_anmeldung_id;

        SELECT a.beneficiary_user_id, a.kurs_id
          INTO v_beneficiary_id, v_kurs_id
          FROM public.intensivwoche_anmeldungen a
         WHERE a.id = v_anmeldung_id;

        IF v_beneficiary_id IS NOT NULL AND v_kurs_id IS NOT NULL THEN
            SELECT k.klassenstufen INTO v_klassenstufen
              FROM public.intensivwoche_kurse k
             WHERE k.id = v_kurs_id;

            v_area_key := NULL;
            IF v_klassenstufen && ARRAY['5. Klasse'::text, '6. Klasse'::text] THEN
                v_area_key := 'langzeitgymi';
            ELSIF v_klassenstufen && ARRAY['2. Sek'::text, '3. Sek'::text, 'Sekundarschule'::text] THEN
                v_area_key := 'kurzgymi';
            ELSIF v_klassenstufen && ARRAY['BMS'::text] THEN
                v_area_key := 'bms';
            ELSIF v_klassenstufen && ARRAY['Matura'::text, 'Gymnasium'::text] THEN
                v_area_key := 'matura';
            ELSE
                v_area_key := 'langzeitgymi';
            END IF;

            IF v_area_key IS NOT NULL THEN
                SELECT ma.id INTO v_area_id
                  FROM public.material_areas ma
                 WHERE ma.key = v_area_key
                 LIMIT 1;

                IF v_area_id IS NOT NULL THEN
                    INSERT INTO public.material_access_grants (
                        user_id,
                        area_id,
                        status,
                        valid_from,
                        valid_until,
                        source_kind,
                        source_id,
                        created_at
                    )
                    VALUES (
                        v_beneficiary_id,
                        v_area_id,
                        'active',
                        now(),
                        now() + interval '1 year',
                        'course_booking',
                        v_anmeldung_id,
                        now()
                    )
                    ON CONFLICT (user_id, area_id, source_kind, source_id)
                    WHERE source_id IS NOT NULL
                    DO UPDATE SET
                        status = 'active',
                        revoked_at = NULL,
                        valid_until = GREATEST(
                            COALESCE(public.material_access_grants.valid_until, now()),
                            now() + interval '1 year'
                        );
                END IF;
            END IF;
        END IF;
    END IF;

    RETURN QUERY
    SELECT v_payment_id, v_anmeldung_id, p_status;
END;
$$;

REVOKE ALL ON FUNCTION public.process_stripe_payment_update(TEXT, TEXT, TEXT, JSONB, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.process_stripe_payment_update(TEXT, TEXT, TEXT, JSONB, UUID) TO service_role;

COMMENT ON FUNCTION public.process_stripe_payment_update(TEXT, TEXT, TEXT, JSONB, UUID) IS
  'Atomically updates payment status (matched by p_payment_id, checkout_session_id, or payment_intent_id), confirms/revokes course enrollment, and idempotently provisions/revokes material access grants.';

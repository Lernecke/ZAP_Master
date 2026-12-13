-- Migration: 20261007100000_harden_post_better_auth_security_and_grants.sql
-- Description:
--   Remediates three security/schema regressions surfaced by `supabase test db`
--   and `supabase db lint --level error --fail-on error` after the Better Auth
--   migration (`20260804090000_migrate_profiles_to_user.sql`):
--   1. Revoke direct INSERT on `public.intensivwoche_anmeldungen` from `anon`
--      and `authenticated` (re-granted by Supabase default privileges on fresh
--      local reset). `book_intensivwoche_kurs()` remains the sole write path.
--   2. Restore explicit `SET search_path TO ''` on `SECURITY DEFINER` helpers
--      `public.is_admin()` and `public.is_content_manager()`.
--   3. Update `public.accept_mentorship_request(uuid)` for TEXT user IDs
--      (`auth.uid()::text`, `v_mentor_id TEXT`, `v_mentee_id TEXT`) after
--      `mentorship_requests` / `mentorship_relations` migrated to `public."user"(id)`.

-- 1. Enforce minimal grants on public.intensivwoche_anmeldungen
REVOKE INSERT ON TABLE public.intensivwoche_anmeldungen FROM anon, authenticated;

-- 2. Restore fixed empty search_path on SECURITY DEFINER helper functions
ALTER FUNCTION public.is_admin() SET search_path TO '';
ALTER FUNCTION public.is_content_manager() SET search_path TO '';

-- 3. Fix TEXT vs UUID comparison in public.accept_mentorship_request(uuid)
CREATE OR REPLACE FUNCTION public.accept_mentorship_request(request_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_request RECORD;
  v_relation_id UUID;
  v_mentor_id TEXT;
  v_mentee_id TEXT;
  v_listing RECORD;
BEGIN
  SELECT * INTO v_request
    FROM public.mentorship_requests
   WHERE id = request_id AND status = 'PENDING';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request nicht gefunden oder nicht mehr PENDING';
  END IF;

  IF v_request.target_id != auth.uid()::text THEN
    RAISE EXCEPTION 'Nur der Target kann die Anfrage akzeptieren';
  END IF;

  SELECT * INTO v_listing
    FROM public.mentorship_listings
   WHERE id = v_request.listing_id;

  IF v_listing.type = 'OFFER' THEN
    v_mentor_id := v_request.target_id;
    v_mentee_id := v_request.requester_id;
  ELSE
    v_mentor_id := v_request.requester_id;
    v_mentee_id := v_request.target_id;
  END IF;

  INSERT INTO public.mentorship_relations (
    mentor_id,
    mentee_id,
    original_request_id,
    original_listing_id
  )
  VALUES (
    v_mentor_id,
    v_mentee_id,
    request_id,
    v_request.listing_id
  )
  RETURNING id INTO v_relation_id;

  UPDATE public.mentorship_requests
     SET status = 'ACCEPTED', responded_at = NOW()
   WHERE id = request_id;

  RETURN v_relation_id;
END;
$function$;

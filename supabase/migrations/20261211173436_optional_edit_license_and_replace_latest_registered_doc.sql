ALTER TABLE public.business_listing_edit_requests
  ALTER COLUMN license_storage_path DROP NOT NULL,
  ALTER COLUMN license_original_name DROP NOT NULL;

ALTER TABLE public.business_listing_edit_requests
  DROP CONSTRAINT IF EXISTS business_listing_edit_license_pair_check;
ALTER TABLE public.business_listing_edit_requests
  ADD CONSTRAINT business_listing_edit_license_pair_check
  CHECK ((license_storage_path IS NULL) = (license_original_name IS NULL));

DROP POLICY IF EXISTS "owners submit listing edit requests" ON public.business_listing_edit_requests;
CREATE POLICY "owners submit listing edit requests"
  ON public.business_listing_edit_requests FOR INSERT TO authenticated
  WITH CHECK (
    owner_id = (SELECT auth.uid())
    AND status = 'pending'
    AND (
      (license_storage_path IS NULL AND license_original_name IS NULL)
      OR (
        license_storage_path IS NOT NULL
        AND license_original_name IS NOT NULL
        AND split_part(license_storage_path, '/', 1) = owner_id::text
        AND nullif(trim(license_original_name), '') IS NOT NULL
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(photo_files) AS p(item)
      WHERE coalesce(split_part(p.item->>'storage_path', '/', 1), '') <> owner_id::text
        OR nullif(trim(p.item->>'original_name'), '') IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM public.business_listings l
      WHERE l.id = listing_id
        AND l.owner_id = (SELECT auth.uid())
        AND l.publication_status = 'approved'
    )
  );

CREATE OR REPLACE FUNCTION public.review_business_listing_edit(
  p_request_id uuid,
  p_action text,
  p_admin_note text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  edit_request public.business_listing_edit_requests%rowtype;
  changes jsonb;
BEGIN
  IF NOT public.is_marketplace_admin() THEN
    RAISE EXCEPTION 'Administrator access is required';
  END IF;

  SELECT * INTO edit_request
  FROM public.business_listing_edit_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Edit request was not found';
  END IF;
  IF edit_request.status <> 'pending' THEN
    RAISE EXCEPTION 'Edit request has already been reviewed';
  END IF;

  IF p_action = 'approve' THEN
    changes := edit_request.proposed_changes;
    UPDATE public.business_listings
    SET industry = changes->>'industry',
        state = changes->>'location',
        area = changes->>'area',
        asking_price = (changes->>'price')::numeric,
        annual_revenue = (changes->>'revenue')::numeric,
        annual_profit = (changes->>'profit')::numeric,
        employees = nullif(nullif(changes->>'employees', 'N/A'), '')::integer,
        years_operating = coalesce(nullif(changes->>'age', '')::numeric, 0),
        description = coalesce(changes->>'desc', ''),
        updated_at = now()
    WHERE id = edit_request.listing_id AND publication_status = 'approved';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'The listing is no longer approved';
    END IF;

    UPDATE public.business_listing_private
    SET business_name = changes->>'name'
    WHERE listing_id = edit_request.listing_id AND owner_id = edit_request.owner_id;

    IF edit_request.license_storage_path IS NOT NULL THEN
      DELETE FROM public.listing_files
      WHERE listing_id = edit_request.listing_id
        AND file_kind = 'business_document'
        AND document_kind = 'biz_reg';

      INSERT INTO public.listing_files
        (listing_id, owner_id, file_kind, document_kind, storage_path, original_name)
      VALUES
        (edit_request.listing_id, edit_request.owner_id, 'business_document', 'biz_reg',
         edit_request.license_storage_path, edit_request.license_original_name);
    END IF;

    IF jsonb_array_length(edit_request.photo_files) > 0 THEN
      DELETE FROM public.listing_files
      WHERE listing_id = edit_request.listing_id AND file_kind = 'photo';

      INSERT INTO public.listing_files
        (listing_id, owner_id, file_kind, document_kind, storage_path, original_name)
      SELECT edit_request.listing_id, edit_request.owner_id, 'photo', NULL,
             p.item->>'storage_path', p.item->>'original_name'
      FROM jsonb_array_elements(edit_request.photo_files) AS p(item);
    END IF;

    UPDATE public.business_listing_edit_requests
    SET status = 'approved', admin_note = coalesce(p_admin_note, ''),
        reviewed_at = now(), reviewed_by = (SELECT auth.uid())
    WHERE id = p_request_id;
  ELSIF p_action = 'reject' THEN
    UPDATE public.business_listing_edit_requests
    SET status = 'rejected', admin_note = coalesce(p_admin_note, ''),
        reviewed_at = now(), reviewed_by = (SELECT auth.uid())
    WHERE id = p_request_id;
  ELSE
    RAISE EXCEPTION 'Action must be approve or reject';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.review_business_listing_edit(uuid, text, text) FROM public;
GRANT EXECUTE ON FUNCTION public.review_business_listing_edit(uuid, text, text) TO authenticated;

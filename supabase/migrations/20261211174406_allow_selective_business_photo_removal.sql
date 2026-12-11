ALTER TABLE public.business_listing_edit_requests
  DROP CONSTRAINT IF EXISTS business_listing_edit_photo_count_check;
ALTER TABLE public.business_listing_edit_requests
  ADD CONSTRAINT business_listing_edit_photo_count_check
  CHECK (jsonb_array_length(photo_files) BETWEEN 0 AND 8);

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
    AND jsonb_array_length(coalesce(proposed_changes->'remove_photo_paths', '[]'::jsonb)) <= 8
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(coalesce(proposed_changes->'remove_photo_paths', '[]'::jsonb)) AS removed(path)
      WHERE NOT EXISTS (
        SELECT 1
        FROM public.listing_files f
        WHERE f.listing_id = business_listing_edit_requests.listing_id
          AND f.owner_id = (SELECT auth.uid())
          AND f.file_kind = 'photo'
          AND f.storage_path = removed.path
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(photo_files) AS p(item)
      WHERE coalesce(split_part(p.item->>'storage_path', '/', 1), '') <> owner_id::text
        OR nullif(trim(p.item->>'original_name'), '') IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM public.business_listings l
      WHERE l.id = business_listing_edit_requests.listing_id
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
  removed_photo_paths text[];
  final_photo_count integer;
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

    removed_photo_paths := ARRAY(
      SELECT jsonb_array_elements_text(coalesce(changes->'remove_photo_paths', '[]'::jsonb))
    );
    IF cardinality(removed_photo_paths) > 0 THEN
      DELETE FROM public.listing_files
      WHERE listing_id = edit_request.listing_id
        AND owner_id = edit_request.owner_id
        AND file_kind = 'photo'
        AND storage_path = ANY(removed_photo_paths);
    END IF;

    IF jsonb_array_length(edit_request.photo_files) > 0 THEN
      INSERT INTO public.listing_files
        (listing_id, owner_id, file_kind, document_kind, storage_path, original_name)
      SELECT edit_request.listing_id, edit_request.owner_id, 'photo', NULL,
             p.item->>'storage_path', p.item->>'original_name'
      FROM jsonb_array_elements(edit_request.photo_files) AS p(item);
    END IF;

    IF cardinality(removed_photo_paths) > 0 OR jsonb_array_length(edit_request.photo_files) > 0 THEN
      SELECT count(*) INTO final_photo_count
      FROM public.listing_files
      WHERE listing_id = edit_request.listing_id AND file_kind = 'photo';
      IF final_photo_count < 2 OR final_photo_count > 8 THEN
        RAISE EXCEPTION 'A listing must have between 2 and 8 photos after edits';
      END IF;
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

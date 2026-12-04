-- Certificates of completion for the PhishGuard Cyber Academy.
-- Paste this whole file into the Supabase SQL Editor and run it once.
--
-- Security model:
--   * Certificate rows are inserted only by the server (service role).
--   * Students can read only their own certificates.
--   * Admins can read all certificates and revoke them.
--   * Public verification goes through the server function, never direct RLS.

CREATE TABLE IF NOT EXISTS public.certificates (
  id text PRIMARY KEY,
  short_code text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course_id text NOT NULL,
  student_name text NOT NULL CHECK (char_length(student_name) BETWEEN 2 AND 120),
  course_title text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL,
  study_seconds integer NOT NULL DEFAULT 0 CHECK (study_seconds >= 0),
  status text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'revoked')),
  is_test boolean NOT NULL DEFAULT false,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT certificates_revocation_state CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
);

-- One real certificate per student per course. Admin test certificates are
-- deliberately excluded so they can be issued repeatedly.
CREATE UNIQUE INDEX IF NOT EXISTS certificates_user_course_real_unique
  ON public.certificates (user_id, course_id)
  WHERE is_test = false;

CREATE INDEX IF NOT EXISTS certificates_user_issued_idx
  ON public.certificates (user_id, issued_at DESC);

CREATE INDEX IF NOT EXISTS certificates_short_code_idx
  ON public.certificates (short_code);

ALTER TABLE public.certificates ENABLE ROW LEVEL SECURITY;

-- No insert/delete access for browser roles. The service role bypasses RLS.
REVOKE ALL ON public.certificates FROM anon, authenticated;
GRANT SELECT ON public.certificates TO authenticated;
GRANT UPDATE (status, revoked_at, revoked_by) ON public.certificates TO authenticated;
GRANT ALL ON public.certificates TO service_role;

CREATE POLICY "Students read own certificates"
  ON public.certificates
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Admins read all certificates"
  ON public.certificates
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE POLICY "Admins revoke certificates"
  ON public.certificates
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

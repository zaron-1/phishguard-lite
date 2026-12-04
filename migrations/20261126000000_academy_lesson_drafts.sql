-- Server-owned drafts for progressively generated academy lessons.
-- Clients can never write section text; only the service role can.
CREATE TABLE IF NOT EXISTS public.academy_lesson_drafts (
  lesson_id text NOT NULL,
  user_id uuid NOT NULL,
  outline jsonb NOT NULL,
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'building',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, user_id)
);

ALTER TABLE public.academy_lesson_drafts ENABLE ROW LEVEL SECURITY;
-- No policies for authenticated users: only service_role (bypasses RLS) may access.
GRANT ALL ON public.academy_lesson_drafts TO service_role;

CREATE TRIGGER academy_lesson_drafts_updated_at
  BEFORE UPDATE ON public.academy_lesson_drafts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

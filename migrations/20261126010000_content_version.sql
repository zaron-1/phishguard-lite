-- Cache invalidation for regenerated lessons.
-- Paste into the Supabase SQL editor and run.
ALTER TABLE public.academy_lessons
  ADD COLUMN IF NOT EXISTS content_version integer NOT NULL DEFAULT 1;

-- Existing cached lessons use the old format (version 1). The app expects
-- version 2, so they are regenerated on next open with the new structure.
UPDATE public.academy_lessons SET content_version = 1 WHERE content_version IS NULL;

-- New lessons written by the app use content_version = 2 (see CONTENT_VERSION).

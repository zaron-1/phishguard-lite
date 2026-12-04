-- Persistent per-user AI Tutor conversations, including Cyber Academy chats.

CREATE TABLE IF NOT EXISTS public.tutor_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New chat',
  lesson_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tutor_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.tutor_threads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tutor_threads_user_updated_idx
  ON public.tutor_threads (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS tutor_messages_thread_created_idx
  ON public.tutor_messages (thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS tutor_messages_user_idx
  ON public.tutor_messages (user_id);

ALTER TABLE public.tutor_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tutor_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tutor_threads FROM anon;
REVOKE ALL ON public.tutor_messages FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tutor_threads TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tutor_messages TO authenticated;
GRANT ALL ON public.tutor_threads TO service_role;
GRANT ALL ON public.tutor_messages TO service_role;

CREATE POLICY "Users select own tutor threads"
  ON public.tutor_threads FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Users insert own tutor threads"
  ON public.tutor_threads FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users update own tutor threads"
  ON public.tutor_threads FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own tutor threads"
  ON public.tutor_threads FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users select own tutor messages"
  ON public.tutor_messages FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Users insert own tutor messages"
  ON public.tutor_messages FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.tutor_threads t
      WHERE t.id = thread_id AND t.user_id = auth.uid()
    )
  );
CREATE POLICY "Users update own tutor messages"
  ON public.tutor_messages FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users delete own tutor messages"
  ON public.tutor_messages FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

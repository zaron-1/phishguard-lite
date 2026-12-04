import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { UIMessage } from "ai";

export type TutorThread = {
  id: string;
  title: string;
  lessonId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TutorMessage = {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
};

const CreateThreadInput = z.object({
  title: z.string().min(1).max(200).optional(),
  lessonId: z.string().max(200).nullable().optional(),
});

const ThreadIdInput = z.object({ threadId: z.string().uuid() });

function mapThread(row: any): TutorThread {
  return {
    id: row.id,
    title: row.title ?? "New chat",
    lessonId: row.lesson_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: any): TutorMessage {
  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role === "assistant" ? "assistant" : "user",
    content: row.content ?? "",
    createdAt: row.created_at,
  };
}

export function tutorMessageToUiMessage(message: TutorMessage): UIMessage {
  return {
    id: message.id,
    role: message.role,
    parts: [{ type: "text", text: message.content }],
  };
}

export const createTutorThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => CreateThreadInput.parse(input ?? {}))
  .handler(async ({ context, data }): Promise<TutorThread> => {
    const { data: row, error } = await context.supabase
      .from("tutor_threads")
      .insert({
        user_id: context.userId,
        title: data.title?.trim() || "New chat",
        lesson_id: data.lessonId ?? null,
      })
      .select("*")
      .single();
    if (error || !row) throw new Error("Could not create a new chat.");
    return mapThread(row);
  });

export const listTutorThreads = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<TutorThread[]> => {
    const { data, error } = await context.supabase
      .from("tutor_threads")
      .select("*")
      .eq("user_id", context.userId)
      .order("updated_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("Could not load chat history.");
    return (data ?? []).map(mapThread);
  });

export const listTutorMessages = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ThreadIdInput.parse(input))
  .handler(async ({ context, data }): Promise<TutorMessage[]> => {
    const { data: thread, error: threadError } = await context.supabase
      .from("tutor_threads")
      .select("id")
      .eq("id", data.threadId)
      .eq("user_id", context.userId)
      .maybeSingle();
    if (threadError) throw new Error("Could not load this chat.");
    if (!thread) throw new Error("Chat not found.");

    const { data: rows, error } = await context.supabase
      .from("tutor_messages")
      .select("*")
      .eq("thread_id", data.threadId)
      .eq("user_id", context.userId)
      .order("created_at", { ascending: true })
      .limit(200);
    if (error) throw new Error("Could not load messages.");
    return (rows ?? []).map((row) => tutorMessageToUiMessage(mapMessage(row)));
  });

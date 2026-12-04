import { createFileRoute } from "@tanstack/react-router";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { createAiProvider, isAiConfigured } from "@/lib/ai-gateway.server";

type AcademyLessonContext = {
  lessonId?: string | null;
  title?: string | null;
  text?: string | null;
  courseTitle?: string | null;
  objectives?: unknown;
  keyTakeaways?: unknown;
};

type ChatRequestBody = {
  messages?: unknown;
  threadId?: unknown;
  lessonId?: unknown;
  lessonContext?: unknown;
};

const MAX_MESSAGES = 50;
const MAX_TOTAL_CHARS = 24000;
/** Faster answers: system prompt + this many latest messages only. */
const MAX_CONTEXT_MESSAGES = 12;

const SYSTEM_PROMPT = `You are the PhishGuard Cybersecurity AI Tutor, an expert, friendly instructor.
You teach cybersecurity from absolute beginner to advanced. Topics include: phishing & social engineering,
malware, networking, ethical hacking, penetration testing tools, cloud security, cryptography, certifications
(Security+, CEH, OSCP, CISSP, etc.), and security best practices.
Adapt explanations to the learner's level. Use clear structure, short paragraphs, and concrete examples.
Use markdown formatting. Keep answers focused. Never provide instructions that enable real-world illegal attacks;
explain concepts defensively and ethically.`;

const ACADEMY_SYSTEM_ADDENDUM = `You are embedded inside the PhishGuard Cyber Academy lesson view.
Use the active lesson below as your primary context. Answer relative to it, be accurate, and say when something
is not covered by the lesson. Help summarize, explain simply, give real-world examples, and create quick practice checks.
Do not reveal hidden answer keys unless the learner asks for feedback.`;

function messageText(message: UIMessage | undefined): string {
  if (!message) return "";
  return message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function stringList(value: unknown, maxItems = 20): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .slice(0, maxItems)
    .map((item) => item.slice(0, 500));
}

function lessonContextFrom(value: unknown): AcademyLessonContext | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return {
    lessonId: cleanString(v.lessonId, 200),
    title: cleanString(v.title, 300),
    text: cleanString(v.text, 100000),
    courseTitle: cleanString(v.courseTitle, 300),
    objectives: stringList(v.objectives),
    keyTakeaways: stringList(v.keyTakeaways),
  };
}

function systemPromptFor(lesson: AcademyLessonContext | null): string {
  if (!lesson?.title && !lesson?.text) return SYSTEM_PROMPT;
  const context = `
ACTIVE LESSON
Lesson title: ${lesson.title ?? "Untitled lesson"}
Course: ${lesson.courseTitle ?? "Cyber Academy"}
Lesson ID: ${lesson.lessonId ?? "unknown"}
Objectives: ${(lesson.objectives as string[] | undefined)?.join("; ") || "not provided"}
Key takeaways: ${(lesson.keyTakeaways as string[] | undefined)?.join("; ") || "not provided"}
Lesson text:
${lesson.text ?? "not provided"}`;
  return `${SYSTEM_PROMPT}\n${ACADEMY_SYSTEM_ADDENDUM}\n${context}`;
}

async function resolveUserId(request: Request): Promise<string | null> {
  const authHeader = request.headers.get("Authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: ChatRequestBody;
        try {
          body = (await request.json()) as ChatRequestBody;
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        const { messages } = body;
        if (!Array.isArray(messages)) {
          return new Response("Messages are required", { status: 400 });
        }
        if (messages.length === 0 || messages.length > MAX_MESSAGES) {
          return new Response("Invalid number of messages", { status: 400 });
        }

        const totalChars = (messages as UIMessage[]).reduce((sum, m) => sum + messageText(m).length, 0);
        if (totalChars > MAX_TOTAL_CHARS) {
          return new Response("Message payload too large", { status: 413 });
        }

        const userId = await resolveUserId(request);
        if (!userId) return new Response("Unauthorized", { status: 401 });

        if (!isAiConfigured()) {
          console.error("[chat] AI is not configured. Set OPENAI_API_KEY (or LOVABLE_API_KEY).");
          return new Response("AI service is not configured", { status: 500 });
        }

        // Limit model context: system prompt + last 12 messages. The lesson
        // context is included in `system`, not counted as a chat message.
        const recentMessages = (messages as UIMessage[]).slice(-MAX_CONTEXT_MESSAGES);
        const lastUserText = messageText(recentMessages.filter((m) => m.role === "user").at(-1));
        const lesson = lessonContextFrom(body.lessonContext);
        const threadId = cleanString(body.threadId, 100);
        const lessonId = cleanString(body.lessonId, 200) ?? lesson?.lessonId ?? null;

        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          if (threadId) {
            const { data: thread, error } = await supabaseAdmin
              .from("tutor_threads")
              .select("id")
              .eq("id", threadId)
              .eq("user_id", userId)
              .maybeSingle();
            if (error || !thread) return new Response("Chat not found", { status: 403 });
          }

          const { provider, modelId } = createAiProvider();
          const model = provider(modelId);
          const result = streamText({
            model,
            system: systemPromptFor(lesson),
            // AI SDK `streamText` returns a ReadableStream and streams UI
            // message chunks progressively. Keep model context bounded.
            messages: await convertToModelMessages(recentMessages),
            onFinish: async ({ text }) => {
              if (!threadId) return;
              try {
                const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
                const { error: userError } = await supabaseAdmin.from("tutor_messages").insert({
                  thread_id: threadId,
                  user_id: userId,
                  role: "user",
                  content: lastUserText,
                });
                if (userError) throw userError;
                const { error: assistantError } = await supabaseAdmin.from("tutor_messages").insert({
                  thread_id: threadId,
                  user_id: userId,
                  role: "assistant",
                  content: text,
                });
                if (assistantError) throw assistantError;
                await supabaseAdmin
                  .from("tutor_threads")
                  .update({ updated_at: new Date().toISOString() })
                  .eq("id", threadId)
                  .eq("user_id", userId);
              } catch (e) {
                console.error("Failed to persist tutor chat:", e);
              }
            },
          });

          return result.toUIMessageStreamResponse({
            originalMessages: messages as UIMessage[],
          });
        } catch (err) {
          console.error("Tutor chat error:", err);
          return new Response("AI service error", { status: 500 });
        }
      },
    },
  },
});

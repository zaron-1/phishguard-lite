import { createFileRoute } from "@tanstack/react-router";
import { convertToModelMessages, streamText, type UIMessage } from "ai";
import { createAiProvider, isAiConfigured } from "@/lib/ai-gateway.server";

type ChatRequestBody = { messages?: unknown };

const MAX_MESSAGES = 50;
const MAX_TOTAL_CHARS = 24000;


const SYSTEM_PROMPT = `You are the PhishGuard Cybersecurity AI Tutor, an expert, friendly instructor.
You teach cybersecurity from absolute beginner to advanced. Topics include: phishing & social engineering,
malware, networking, ethical hacking, penetration testing tools, cloud security, cryptography, certifications
(Security+, CEH, OSCP, CISSP, etc.), and security best practices.
Adapt explanations to the learner's level. Use clear structure, short paragraphs, and concrete examples.
Use markdown formatting. Keep answers focused. Never provide instructions that enable real-world illegal attacks;
explain concepts defensively and ethically.`;

function messageText(message: UIMessage | undefined): string {
  if (!message) return "";
  return message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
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
        const { messages } = (await request.json()) as ChatRequestBody;
        if (!Array.isArray(messages)) {
          return new Response("Messages are required", { status: 400 });
        }

        if (messages.length === 0 || messages.length > MAX_MESSAGES) {
          return new Response("Invalid number of messages", { status: 400 });
        }

        const totalChars = (messages as UIMessage[]).reduce(
          (sum, m) => sum + messageText(m).length,
          0,
        );
        if (totalChars > MAX_TOTAL_CHARS) {
          return new Response("Message payload too large", { status: 413 });
        }

        const userId = await resolveUserId(request);
        if (!userId) {
          return new Response("Unauthorized", { status: 401 });
        }

        if (!isAiConfigured()) {
          console.error(
            "[chat] AI is not configured. Set OPENAI_API_KEY (or LOVABLE_API_KEY).",
          );
          return new Response("AI service is not configured", { status: 500 });
        }

        const conversationId = crypto.randomUUID();
        const lastUserText = messageText(
          (messages as UIMessage[]).filter((m) => m.role === "user").at(-1),
        );

        try {
          const { provider, modelId } = createAiProvider();
          const model = provider(modelId);
          const result = streamText({
            model,
            system: SYSTEM_PROMPT,
            messages: await convertToModelMessages(messages as UIMessage[]),
            onFinish: async ({ text }) => {
              try {
                const { supabaseAdmin } = await import(
                  "@/integrations/supabase/client.server"
                );
                await supabaseAdmin.from("ai_chats").insert([
                  {
                    user_id: userId,
                    conversation_id: conversationId,
                    role: "user",
                    content: lastUserText,
                  },
                  {
                    user_id: userId,
                    conversation_id: conversationId,
                    role: "assistant",
                    content: text,
                  },
                ]);
              } catch (e) {
                console.error("Failed to persist chat:", e);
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

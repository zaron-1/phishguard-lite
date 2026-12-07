import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { Loader2, SendHorizonal, Sparkles } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createTutorThread,
  listTutorMessages,
  tutorMessageToUiMessage,
  type TutorThread,
} from "@/lib/tutor.functions";
import { useServerFn } from "@tanstack/react-start";

export type TutorLessonContext = {
  lessonId?: string | null;
  title?: string | null;
  text?: string | null;
  courseTitle?: string | null;
  objectives?: string[];
  keyTakeaways?: string[];
};

type TutorChatProps = {
  threadId?: string | null;
  lessonId?: string | null;
  lessonContext?: TutorLessonContext | null;
  quickActions?: string[];
  onThreadCreated?: (thread: TutorThread) => void;
  onThreadUpdated?: () => void;
  className?: string;
  placeholder?: string;
  compact?: boolean;
};

const DEFAULT_QUICK_ACTIONS = [
  "Summarize lesson",
  "Explain simply",
  "Real-world examples",
  "Quick practice check",
];

function messageText(message: UIMessage): string {
  return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

async function authHeaders(): Promise<Record<string, string>> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function TutorChat({
  threadId = null,
  lessonId = null,
  lessonContext = null,
  quickActions,
  onThreadCreated,
  onThreadUpdated,
  className = "",
  placeholder = "Ask the tutor a question…",
  compact = false,
}: TutorChatProps) {
  const createThread = useServerFn(createTutorThread);
  const loadMessages = useServerFn(listTutorMessages);
  const [input, setInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const threadIdRef = useRef<string | null>(threadId ?? null);
  const lessonIdRef = useRef<string | null>(lessonId ?? null);
  const lessonContextRef = useRef<TutorLessonContext | null>(lessonContext ?? null);

  useEffect(() => {
    threadIdRef.current = threadId ?? null;
  }, [threadId]);

  useEffect(() => {
    lessonIdRef.current = lessonId ?? lessonContext?.lessonId ?? null;
    lessonContextRef.current = lessonContext ?? null;
  }, [lessonId, lessonContext]);

  const { messages, sendMessage, setMessages, status } = useChat({
    id: threadId ?? undefined,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      headers: async (): Promise<Record<string, string>> => authHeaders(),
      body: async () => ({
        threadId: threadIdRef.current,
        lessonId: lessonIdRef.current,
        lessonContext: lessonContextRef.current,
      }),
    }),
    onError: (err) => toast.error(err.message || "The tutor is unavailable right now."),
  });

  const isLoading = status === "submitted" || status === "streaming";

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

  useEffect(() => {
    let cancelled = false;
    threadIdRef.current = threadId ?? null;
    if (!threadId) {
      setMessages([]);
      return () => {
        cancelled = true;
      };
    }
    setMessages([]);
    loadMessages({ data: { threadId } })
      .then((loaded) => {
        if (!cancelled) setMessages(loaded.map(tutorMessageToUiMessage));
      })
      .catch((error: Error) => toast.error(error.message || "Could not load this chat."));
    return () => {
      cancelled = true;
    };
  }, [threadId, loadMessages, setMessages]);

  const ensureThread = async (firstText: string): Promise<string | null> => {
    if (threadIdRef.current) return threadIdRef.current;
    try {
      const thread = await createThread({
        data: {
          title: firstText.slice(0, 80) || "New chat",
          lessonId: lessonIdRef.current,
        },
      });
      threadIdRef.current = thread.id;
      onThreadCreated?.(thread);
      return thread.id;
    } catch (error) {
      toast.error((error as Error).message || "Could not create a new chat.");
      return null;
    }
  };

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || isLoading) return;
    const currentThreadId = await ensureThread(trimmed);
    if (!currentThreadId) return;
    setInput("");
    await sendMessage({ text: trimmed });
    onThreadUpdated?.();
  };

  return (
    <div className={`flex min-h-0 w-full flex-1 flex-col ${className}`}>
      <div
        className={`min-h-0 w-full flex-1 space-y-4 overflow-y-auto overflow-x-hidden rounded-xl border bg-card p-3 sm:p-4 ${compact ? "" : "min-h-[18rem]"}`}
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
            <p className="text-sm text-muted-foreground">
              {lessonContext?.title
                ? `Ask about “${lessonContext.title}”.`
                : "Ask anything about cybersecurity — from phishing to passwords."}
            </p>
          </div>
        ) : (
          messages.map((m) => {
            const text = messageText(m);
            const isUser = m.role === "user";
            return (
              <div key={m.id} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
                <div
                  className={`min-w-0 max-w-[92%] rounded-2xl px-4 py-2 text-sm break-words ${
                    isUser ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                  }`}
                >
                  {isUser ? (
                    text
                  ) : (
                    <div className="prose prose-sm max-w-none break-words [overflow-wrap:anywhere] dark:prose-invert [&_a]:break-all [&_code]:break-all [&_pre]:whitespace-pre-wrap [&_pre]:break-words [&_pre]:overflow-x-hidden">
                      <ReactMarkdown>{text}</ReactMarkdown>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
        {status === "submitted" && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Thinking…
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {(quickActions ?? (lessonContext ? DEFAULT_QUICK_ACTIONS : [])).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {(quickActions ?? DEFAULT_QUICK_ACTIONS).map((action) => (
            <Button
              key={action}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              disabled={isLoading}
              onClick={() => void send(action)}
            >
              <Sparkles className="mr-1.5 h-3.5 w-3.5" /> {action}
            </Button>
          ))}
        </div>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
        className="mt-3 flex w-full gap-2 pb-[max(0.25rem,env(safe-area-inset-bottom))]"
      >
        <Input
          placeholder={placeholder}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          disabled={isLoading}
          className="min-h-11 w-full min-w-0 px-4"
        />
        <Button
          type="submit"
          size="icon"
          disabled={isLoading || !input.trim()}
          className="min-h-11 min-w-11 shrink-0"
        >
          <SendHorizonal className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}

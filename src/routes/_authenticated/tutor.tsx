import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { GraduationCap, Loader2, MessageSquare, Plus, School } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TutorChat } from "@/components/tutor-chat";
import { listTutorThreads } from "@/lib/tutor.functions";

export const Route = createFileRoute("/_authenticated/tutor")({
  head: () => ({
    meta: [
      { title: "AI Tutor — PhishGuard Lite" },
      { name: "description", content: "Learn cybersecurity and ask security questions with the PhishGuard AI tutor." },
      { property: "og:title", content: "AI Tutor — PhishGuard Lite" },
      { property: "og:description", content: "Learn cybersecurity and ask security questions with the PhishGuard AI tutor." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Tutor,
});

const SUGGESTIONS = [
  "What is phishing and how do I spot it?",
  "Explain two-factor authentication simply.",
  "How do password managers keep me safe?",
];

function Tutor() {
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const fetchThreads = useServerFn(listTutorThreads);
  const { data: threads, isLoading, refetch } = useQuery({
    queryKey: ["tutor-threads"],
    queryFn: () => fetchThreads(),
  });

  const activeThread = (threads ?? []).find((thread) => thread.id === activeThreadId);

  return (
    <div className="mx-auto flex h-[calc(100vh-8rem)] max-w-6xl flex-col gap-4 md:flex-row">
      <aside className="flex max-h-64 w-full shrink-0 flex-col rounded-xl border bg-card p-3 md:max-h-none md:w-72">
        <Button
          type="button"
          variant="outline"
          className="mb-3 w-full justify-start"
          onClick={() => setActiveThreadId(null)}
        >
          <Plus className="mr-2 h-4 w-4" /> New Chat
        </Button>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Chat history</p>
          {isLoading ? (
            <div className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : (threads ?? []).length === 0 ? (
            <p className="p-2 text-sm text-muted-foreground">No previous conversations yet.</p>
          ) : (
            (threads ?? []).map((thread) => (
              <button
                key={thread.id}
                type="button"
                onClick={() => setActiveThreadId(thread.id)}
                className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                  activeThreadId === thread.id ? "bg-primary/10 text-primary" : "hover:bg-muted"
                }`}
              >
                <span className="flex items-center gap-2">
                  {thread.lessonId ? <School className="h-3.5 w-3.5 shrink-0" /> : <MessageSquare className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate font-medium">{thread.title}</span>
                </span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">
                  {thread.lessonId ? `Academy · ${thread.lessonId}` : "AI Tutor"} · {new Date(thread.updatedAt).toLocaleDateString()}
                </span>
              </button>
            ))
          )}
        </div>
      </aside>

      <section className="flex min-h-0 flex-1 flex-col">
        <div className="mb-4 flex items-center gap-2">
          <GraduationCap className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-2xl font-bold">{activeThread?.title ?? "AI Tutor"}</h1>
            {activeThread?.lessonId && <p className="text-xs text-muted-foreground">Cyber Academy chat · lesson {activeThread.lessonId}</p>}
          </div>
        </div>

        <TutorChat
          key={activeThreadId ?? "new"}
          threadId={activeThreadId}
          lessonId={activeThread?.lessonId ?? null}
          quickActions={activeThread?.lessonId ? undefined : SUGGESTIONS}
          placeholder="Ask the tutor a question…"
          onThreadCreated={() => void refetch()}
          onThreadUpdated={() => void refetch()}
        />
      </section>
    </div>
  );
}

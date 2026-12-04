import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { markdownComponents } from "@/components/markdown-table";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  Play,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getLessonRef, getCourse, neighbours } from "@/lib/academy/catalog";
import {
  startAcademyLesson,
  regenerateAcademyLesson as regenerateLesson,
  writeAcademySectionFn,
  finalizeAcademyLesson,
  getAcademyOverview,
  saveLessonQuizResult,
  setLessonProgress,
  toggleLessonBookmark,
  type LessonStart,
} from "@/lib/academy.functions";
import { LessonAudio } from "@/components/lesson-audio";
import { AiStudyAssistant } from "@/components/ai-study-assistant";
import type { LessonContent } from "@/lib/academy/generate.server";
import {
  type LessonOutline,
  type DraftSection,
  buildAudioText,
  estimateReadMinutes,
  wordCount,
  headingsFromContent,
} from "@/lib/academy/lesson-builder";

export const Route = createFileRoute("/_authenticated/academy/lesson/$lessonId")({
  head: ({ params }) => {
    const lesson = getLessonRef(params.lessonId);
    const title = lesson ? `${lesson.title} — Cyber Academy` : "Lesson — Cyber Academy";
    const description = lesson
      ? `Learn ${lesson.title} in ${lesson.courseTitle}, a structured cybersecurity course inside PhishGuard.`
      : "AI-written cybersecurity lesson inside the PhishGuard Cyber Academy.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "article" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: LessonPage,
  notFoundComponent: () => <p className="text-sm text-muted-foreground">Lesson not found.</p>,
  errorComponent: () => (
    <p className="text-sm text-muted-foreground">
      This lesson could not be loaded. Please try again.
    </p>
  ),
});

function LessonPage() {
  const { lessonId } = Route.useParams();
  const ref = getLessonRef(lessonId);
  if (!ref) throw notFound();

  const qc = useQueryClient();
  const startLesson = useServerFn(startAcademyLesson);
  const writeSection = useServerFn(writeAcademySectionFn);
  const finalize = useServerFn(finalizeAcademyLesson);
  const loadOverview = useServerFn(getAcademyOverview);
  const saveProgress = useServerFn(setLessonProgress);
  const bookmarkLesson = useServerFn(toggleLessonBookmark);
  const saveQuiz = useServerFn(saveLessonQuizResult);

  const { data: overview } = useQuery({
    queryKey: ["academy", "overview"],
    queryFn: () => loadOverview(),
  });

  const [lesson, setLesson] = useState<LessonContent | null>(null);
  const [outline, setOutline] = useState<LessonOutline | null>(null);
  const [sections, setSections] = useState<DraftSection[]>([]);
  const [progressText, setProgressText] = useState("Preparing your lesson…");
  const [buildError, setBuildError] = useState<string | null>(null);
  const [lockError, setLockError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [pollExpired, setPollExpired] = useState(false);
  const [selected, setSelected] = useState<Record<number, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [bookmarked, setBookmarked] = useState(false);

  // Refs for StrictMode / re-render guard and single-flight polling.
  const startedLessonRef = useRef<string | null>(null);
  const pollInFlightRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);

  const { prev, next } = neighbours(lessonId);
  const course = getCourse(ref.courseSlug)?.course;
  const lessonProgress = overview?.progress.find((p) => p.lessonId === lessonId);
  const completed = lessonProgress?.completed ?? false;
  const bookmarkExists = overview?.bookmarks.some((b) => b.lessonId === lessonId) ?? false;

  useEffect(() => {
    setBookmarked(bookmarkExists);
  }, [bookmarkExists]);

  // Progressive build: cache hit returns instantly; otherwise resume/build
  // one section at a time. No automatic retry on failure.
  const runBuild = useCallback(
    async (existingOutline?: LessonOutline, existingSections?: DraftSection[]) => {
      setBuildError(null);
      setLockError(null);
      setWaiting(false);
      setPollExpired(false);
      try {
        let currentOutline = existingOutline ?? outline;
        let currentSections = existingSections ?? sections;
        if (!currentOutline) {
          const started: LessonStart = await startLesson({ data: { lessonId } });
          if (started.kind === "cached") {
            setLesson(started.lesson);
            setProgressText("");
            return;
          }
          if (started.kind === "waiting") {
            setWaiting(true);
            setProgressText("");
            return;
          }
          currentOutline = started.draft.outline;
          currentSections = started.draft.sections ?? [];
          setOutline(currentOutline);
          setSections(currentSections);
        }

        const sorted = [...currentSections].sort((a, b) => a.index - b.index);
        for (let i = sorted.length; i < currentOutline.sections.length; i++) {
          setProgressText(`Writing section ${i + 1} of ${currentOutline.sections.length}`);
          const previousSummaries = sorted.slice(-8).map((s) => s.summary).filter(Boolean);
          const section = await writeSection({
            data: { lessonId, index: i, outline: currentOutline, previousSummaries },
          });
          sorted.push(section);
          setSections([...sorted]); // finished sections show right away
        }

        setProgressText("Finishing your lesson…");
        const final = await finalize({ data: { lessonId } });
        setLesson(final);
        setProgressText("");
      } catch (e) {
        const message = e instanceof Error ? e.message : "The lesson could not be built.";
        const locked =
          message === "Pass the previous module assessment first." ||
          message === "Finish your active learning path before opening another path.";
        if (locked) setLockError(message);
        else setBuildError(message);
      }
    },
    [lessonId, outline, sections, startLesson, writeSection, finalize],
  );

  // Poll while another build is in progress. Single-flight, chained timeouts,
  // capped at 5 minutes, cleared on unmount or lesson change.
  const pollOnce = useCallback(async () => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      const started: LessonStart = await startLesson({ data: { lessonId } });
      if (started.kind === "cached") {
        setLesson(started.lesson);
        setWaiting(false);
        return;
      }
      if (started.kind === "resume") {
        setWaiting(false);
        void runBuild(started.draft.outline, started.draft.sections);
        return;
      }
      // still waiting → schedule the next single call
      pollTimerRef.current = window.setTimeout(() => void pollOnce(), 3000);
    } catch (e) {
      // A start failure while polling is terminal: show the error instead of
      // spinning forever with no retry.
      const message = e instanceof Error ? e.message : "The lesson could not be built.";
      const locked =
        message === "Pass the previous module assessment first." ||
        message === "Finish your active learning path before opening another path.";
      setWaiting(false);
      setPollExpired(false);
      if (locked) setLockError(message);
      else setBuildError(message);
    } finally {
      pollInFlightRef.current = false;
    }
  }, [lessonId, startLesson, runBuild]);

  useEffect(() => {
    if (!waiting || pollExpired) return;
    const deadline = window.setTimeout(() => setPollExpired(true), 5 * 60_000);
    pollTimerRef.current = window.setTimeout(() => void pollOnce(), 3000);
    return () => {
      window.clearTimeout(deadline);
      if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    };
  }, [waiting, pollExpired, pollOnce]);

  useEffect(() => {
    // StrictMode double-mount for the SAME lesson must not start twice;
    // navigating to a different lesson must start a fresh build.
    if (startedLessonRef.current === lessonId) return;
    startedLessonRef.current = lessonId;
    if (pollTimerRef.current !== null) window.clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
    pollInFlightRef.current = false;
    setLesson(null);
    setOutline(null);
    setSections([]);
    setSelected({});
    setSubmitted(false);
    setBuildError(null);
    setLockError(null);
    setWaiting(false);
    setPollExpired(false);
    setProgressText("Preparing your lesson…");
    void runBuild();
    // runBuild is intentionally omitted — state is managed inside it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId]);

  const progressMutation = useMutation({
    mutationFn: (completedValue: boolean) =>
      saveProgress({ data: { lessonId, completed: completedValue } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["academy"] }),
    onError: () => toast.error("Your progress could not be saved."),
  });

  const bookmarkMutation = useMutation({
    mutationFn: () => bookmarkLesson({ data: { lessonId } }),
    onSuccess: ({ bookmarked: nextValue }) => {
      setBookmarked(nextValue);
      qc.invalidateQueries({ queryKey: ["academy"] });
      toast.success(nextValue ? "Lesson saved for later." : "Lesson removed from saved lessons.");
    },
    onError: () => toast.error("This lesson could not be saved."),
  });

  const quizResult = useMemo(() => {
    if (!lesson?.knowledgeCheck.length) return { score: 0, total: 0 };
    const score = lesson.knowledgeCheck.reduce(
      (total, question, index) => total + (selected[index] === question.correctIndex ? 1 : 0),
      0,
    );
    return { score, total: lesson.knowledgeCheck.length };
  }, [lesson, selected]);

  const submitQuiz = async () => {
    if (!lesson || Object.keys(selected).length < lesson.knowledgeCheck.length) {
      toast.error("Answer every question before checking your knowledge.");
      return;
    }
    setSubmitted(true);
    try {
      await saveQuiz({
        data: {
          lessonId,
          score: quizResult.score,
          total: quizResult.total,
          weakTopics: quizResult.score < quizResult.total ? [ref.title] : [],
        },
      });
      qc.invalidateQueries({ queryKey: ["academy"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Quiz score could not be saved.");
    }
  };

  const audioText = useMemo(() => (lesson ? buildAudioText(lesson.content) : ""), [lesson]);
  const words = useMemo(() => (lesson ? wordCount(lesson.content) : 0), [lesson]);
  const estimatedMinutes = useMemo(() => estimateReadMinutes(words), [words]);

  if (waiting) {
    return (
      <section className="mx-auto flex min-h-[50vh] max-w-4xl flex-col items-center justify-center gap-4 text-center">
        {!pollExpired ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : null}
        <h1 className="text-xl font-semibold">
          {pollExpired ? "Still busy" : "Another build is in progress, checking again…"}
        </h1>
        <p className="max-w-md text-sm text-muted-foreground">
          {pollExpired
            ? "The other build is taking longer than expected. You can keep waiting or retry now."
            : "We'll show the lesson as soon as it's ready."}
        </p>
        <Button
          onClick={() => {
            setPollExpired(false);
            setWaiting(false);
            void runBuild(outline ?? undefined, sections);
          }}
        >
          <RotateCcw className="mr-2 h-4 w-4" /> Retry
        </Button>
        <Button asChild variant="outline">
          <Link to="/academy/course/$courseSlug" params={{ courseSlug: ref.courseSlug }}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to course
          </Link>
        </Button>
      </section>
    );
  }

  if (lockError) {
    return (
      <section className="mx-auto flex min-h-[50vh] max-w-4xl flex-col items-center justify-center gap-4 text-center">
        <h1 className="text-xl font-semibold">This lesson is locked</h1>
        <p role="alert" className="max-w-md text-sm text-muted-foreground">
          {lockError}
        </p>
        <Button asChild variant="outline">
          <Link to="/academy">
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to academy
          </Link>
        </Button>
      </section>
    );
  }

  if (buildError) {
    return (
      <section className="mx-auto flex min-h-[50vh] max-w-4xl flex-col items-center justify-center gap-4 text-center">
        <h1 className="text-xl font-semibold">Lesson could not be built</h1>
        <p role="alert" className="max-w-md text-sm text-muted-foreground">
          {buildError}
        </p>
        <Button onClick={() => void runBuild(outline ?? undefined, sections)}>
          <RotateCcw className="mr-2 h-4 w-4" /> Retry from here
        </Button>
        <Button asChild variant="outline">
          <Link to="/academy/course/$courseSlug" params={{ courseSlug: ref.courseSlug }}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back to course
          </Link>
        </Button>
      </section>
    );
  }

  if (!lesson) {
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-4xl flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span>{progressText}</span>
        {sections.length > 0 && (
          <p className="text-xs">
            {sections.length} of {outline?.sections.length ?? 7} sections written — showing them as they finish.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/academy/course/$courseSlug" params={{ courseSlug: ref.courseSlug }}>
            <ArrowLeft className="mr-1.5 h-4 w-4" /> {course?.title ?? "Course"}
          </Link>
        </Button>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={bookmarked ? "Remove bookmark" : "Save lesson"}
            title={bookmarked ? "Remove bookmark" : "Save lesson"}
            onClick={() => bookmarkMutation.mutate()}
            disabled={bookmarkMutation.isPending}
          >
            {bookmarked ? <BookmarkCheck className="h-5 w-5 text-primary" /> : <Bookmark className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="secondary">Module {ref.moduleIndex + 1}</Badge>
          <span>{ref.moduleTitle}</span>
          <span>·</span>
          <span>Lesson {ref.index + 1}</span>
          <span>·</span>
          <span>
            {words} words · ~{estimatedMinutes} min read / audio at 150 wpm
          </span>
        </div>
        <h1 className="text-3xl font-bold leading-tight md:text-4xl">{lesson.title}</h1>
        <div className="pt-1">
          <AiStudyAssistant
            lessonId={lessonId}
            lessonTitle={lesson.title}
            lessonContent={lesson.content}
            courseTitle={ref.courseTitle}
            objectives={lesson.objectives}
            keyTakeaways={lesson.keyTakeaways}
          />
        </div>
        <p className="text-sm text-muted-foreground">{ref.courseTitle} · {ref.pathTitle}</p>
        {import.meta.env.DEV && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              startedLessonRef.current = null;
              setLesson(null);
              setOutline(null);
              setSections([]);
              void regenerateLesson({ data: { lessonId } }).then(() => {
                startedLessonRef.current = null;
                void runBuild();
              });
            }}
          >
            <RotateCcw className="mr-1.5 h-4 w-4" /> Regenerate lesson (dev)
          </Button>
        )}
      </header>

      {lesson.content && (
        <LessonAudio
          lessonId={lessonId}
          text={audioText}
          outline={
            outline ?? {
              sections: headingsFromContent(lesson.content).map((title) => ({ title, goal: "" })),
              objectives: [], keyTakeaways: [], glossary: [], tools: [], knowledgeCheck: [],
            }
          }
          estimatedMinutes={estimatedMinutes}
        />
      )}

      {lesson.objectives.length > 0 && (
        <Card className="border-primary/25 bg-primary/5">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" /> By the end of this lesson
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-2 text-sm sm:grid-cols-2">
              {lesson.objectives.map((objective) => (
                <li key={objective} className="flex gap-2 text-muted-foreground">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> {objective}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <article className="prose prose-sm max-w-none dark:prose-invert md:prose-base">
        <ReactMarkdown components={markdownComponents}>{lesson.content}</ReactMarkdown>
      </article>

      {lesson.keyTakeaways.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Key takeaways</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {lesson.keyTakeaways.map((takeaway) => (
                <li key={takeaway} className="flex gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> {takeaway}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {lesson.glossary.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Glossary</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            {lesson.glossary.map((entry) => (
              <div key={entry.term} className="rounded-lg border p-3">
                <dt className="text-sm font-semibold">{entry.term}</dt>
                <dd className="mt-1 text-sm text-muted-foreground">{entry.definition}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {lesson.knowledgeCheck.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <Play className="h-5 w-5 text-primary" />
            <h2 className="text-lg font-semibold">Knowledge check</h2>
          </div>
          {lesson.knowledgeCheck.map((question, index) => {
            const answer = selected[index];
            const correct = answer === question.correctIndex;
            return (
              <Card key={`${question.question}-${index}`}>
                <CardHeader>
                  <CardTitle className="text-base">
                    {index + 1}. {question.question}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {question.options.map((option, optionIndex) => {
                    const isAnswer = answer === optionIndex;
                    const isCorrect = submitted && optionIndex === question.correctIndex;
                    const isWrong = submitted && isAnswer && !correct;
                    return (
                      <Button
                        key={option}
                        type="button"
                        variant={
                          isCorrect ? "default" : isWrong ? "destructive" : isAnswer ? "secondary" : "outline"
                        }
                        className="h-auto min-h-10 w-full justify-start whitespace-normal py-2 text-left"
                        onClick={() =>
                          !submitted && setSelected((previous) => ({ ...previous, [index]: optionIndex }))
                        }
                        disabled={submitted}
                      >
                        <span className="mr-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs">
                          {String.fromCharCode(65 + optionIndex)}
                        </span>
                        {option}
                      </Button>
                    );
                  })}
                  {submitted && (
                    <p className={`pt-2 text-sm ${correct ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`}>
                      {correct ? "Correct. " : "Not quite. "}
                      {question.explanation}
                    </p>
                  )}
                </CardContent>
              </Card>
            );
          })}
          {!submitted ? (
            <Button onClick={submitQuiz}>
              <Check className="mr-2 h-4 w-4" /> Check my answers
            </Button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <div className="rounded-lg border bg-card px-4 py-2 text-sm">
                Score: <strong>{quizResult.score}/{quizResult.total}</strong>
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  setSelected({});
                  setSubmitted(false);
                }}
              >
                <RotateCcw className="mr-2 h-4 w-4" /> Try again
              </Button>
            </div>
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-5">
        <Button variant="outline" disabled={!prev} asChild={!!prev}>
          {prev ? (
            <Link to="/academy/lesson/$lessonId" params={{ lessonId: prev.id }}>
              <ChevronLeft className="mr-1.5 h-4 w-4" /> Previous
            </Link>
          ) : (
            <span><ChevronLeft className="mr-1.5 h-4 w-4" /> Previous</span>
          )}
        </Button>
        <Button
          variant={completed ? "secondary" : "default"}
          onClick={() => progressMutation.mutate(!completed)}
          disabled={progressMutation.isPending}
        >
          {progressMutation.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="mr-2 h-4 w-4" />
          )}
          {completed ? "Completed" : "Mark complete"}
        </Button>
        <Button variant="outline" disabled={!next} asChild={!!next}>
          {next ? (
            <Link to="/academy/lesson/$lessonId" params={{ lessonId: next.id }}>
              Next <ChevronRight className="ml-1.5 h-4 w-4" />
            </Link>
          ) : (
            <span>Next <ChevronRight className="ml-1.5 h-4 w-4" /></span>
          )}
        </Button>
      </div>

      <p className="text-center text-xs text-muted-foreground">
        AI-generated learning content is educational. Practise only in systems you own or are
        authorised to test.
      </p>
    </div>
  );
}

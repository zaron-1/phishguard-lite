import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brain, Loader2, CheckCircle2, XCircle, ArrowRight, RotateCcw, Flag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  generateQuizBatch,
  dedupeQuestions,
  normalizeQuestionText,
  type QuizBatch,
  type QuizQuestion,
  type Difficulty,
} from "@/lib/quiz.functions";

export const Route = createFileRoute("/_authenticated/quiz")({
  head: () => ({
    meta: [
      { title: "Cybersecurity Quiz — PhishGuard Lite" },
      {
        name: "description",
        content:
          "Test your cybersecurity knowledge with PhishGuard quizzes at your chosen difficulty.",
      },
      { property: "og:title", content: "Cybersecurity Quiz — PhishGuard Lite" },
      {
        property: "og:description",
        content:
          "Test your cybersecurity knowledge with PhishGuard quizzes at your chosen difficulty.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Quiz,
});

const DIFFICULTIES: { level: Difficulty; description: string }[] = [
  { level: "Beginner", description: "Core concepts and everyday safety basics." },
  { level: "Intermediate", description: "Practical defenses and common attack patterns." },
  { level: "Advanced", description: "Deep technical and expert-level scenarios." },
];

function Quiz() {
  const [difficulty, setDifficulty] = useState<Difficulty | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [score, setScore] = useState({ correct: 0, total: 0 });
  const [queue, setQueue] = useState<QuizQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [asked, setAsked] = useState<string[]>([]);
  const [usedFallback, setUsedFallback] = useState(false);
  const [error, setError] = useState(false);
  const [ended, setEnded] = useState(false);
  const pendingRef = useRef(false);
  const askedRef = useRef<string[]>([]);
  const difficultyRef = useRef<Difficulty | null>(null);

  const generate = useServerFn(generateQuizBatch);

  const mutation = useMutation<QuizBatch, Error, string[]>({
    mutationFn: (recent) =>
      generate({ data: { difficulty: difficultyRef.current!, recentQuestions: recent } }),
    onSuccess: (batch) => {
      setUsedFallback(batch.usedFallback);
      setQueue((prev) => {
        const existing = [
          ...prev.map((q) => normalizeQuestionText(q.question)),
          ...askedRef.current,
        ];
        const fresh = dedupeQuestions(batch.questions, existing);
        return prev.length === 0 ? fresh : [...prev, ...fresh];
      });
      setError(false);
      pendingRef.current = false;
    },
    onError: () => {
      setError(true);
      pendingRef.current = false;
      toast.error("Could not load questions.");
    },
  });

  const fetchBatch = useCallback(
    (recent: string[]) => {
      if (pendingRef.current || !difficultyRef.current) return;
      pendingRef.current = true;
      mutation.mutate(recent);
    },
    [mutation],
  );

  const question = queue[index];
  const answered = selected !== null;

  // Prefetch when 2 questions remain in the current batch.
  useEffect(() => {
    if (!difficulty || ended || error || !question) return;
    const remaining = queue.length - index - 1;
    if (remaining <= 2 && !pendingRef.current) {
      const recent = [...asked, question.question].slice(-20);
      fetchBatch(recent);
    }
  }, [difficulty, ended, error, question, queue.length, index, asked, fetchBatch]);

  const start = (level: Difficulty) => {
    difficultyRef.current = level;
    askedRef.current = [];
    setDifficulty(level);
    setScore({ correct: 0, total: 0 });
    setSelected(null);
    setQueue([]);
    setIndex(0);
    setAsked([]);
    setUsedFallback(false);
    setEnded(false);
    setError(false);
    pendingRef.current = false;
    mutation.reset();
    fetchBatch([]);
  };

  const choose = (i: number) => {
    if (answered || !question) return;
    setSelected(i);
    setScore((s) => ({
      correct: s.correct + (i === question.correctIndex ? 1 : 0),
      total: s.total + 1,
    }));
    const nextAsked = [...askedRef.current, question.question].slice(-20);
    askedRef.current = nextAsked;
    setAsked(nextAsked);
  };

  const next = () => {
    if (!question) return;
    const nextIndex = index + 1;
    if (nextIndex < queue.length) {
      setIndex(nextIndex);
      setSelected(null);
    } else {
      fetchBatch([...asked, question.question].slice(-20));
      setIndex(nextIndex);
      setSelected(null);
    }
  };

  const reset = () => {
    difficultyRef.current = null;
    askedRef.current = [];
    setDifficulty(null);
    setSelected(null);
    mutation.reset();
    setScore({ correct: 0, total: 0 });
    setQueue([]);
    setIndex(0);
    setAsked([]);
    setUsedFallback(false);
    setEnded(false);
    setError(false);
    pendingRef.current = false;
  };

  if (!difficulty) {
    return (
      <div className="mx-auto w-full max-w-3xl min-w-0 space-y-6">
        <div className="flex min-w-0 items-center gap-2">
          <Brain className="h-6 w-6 shrink-0 text-primary" />
          <h1 className="min-w-0 break-words text-2xl font-bold">Cybersecurity Quiz</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          Choose a difficulty to start an endless stream of AI-generated questions.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          {DIFFICULTIES.map(({ level, description }) => (
            <Card
              key={level}
              className="cursor-pointer transition-colors hover:border-primary"
              onClick={() => start(level)}
            >
              <CardHeader>
                <CardTitle className="text-lg">{level}</CardTitle>
              </CardHeader>
              <CardContent className="break-words text-sm text-muted-foreground">
                {description}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (ended) {
    return (
      <div className="mx-auto w-full max-w-3xl min-w-0 space-y-6">
        <div className="flex min-w-0 items-center gap-2">
          <Brain className="h-6 w-6 shrink-0 text-primary" />
          <h1 className="min-w-0 break-words text-2xl font-bold">Cybersecurity Quiz</h1>
          <Badge variant="secondary">{difficulty}</Badge>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Final score</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm">
              You answered <span className="font-bold">{score.correct}</span> of{" "}
              <span className="font-bold">{score.total}</span> correctly.
            </p>
            <div className="flex gap-2">
              <Button onClick={reset} className="w-full sm:w-auto">
                Start again
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Brain className="h-6 w-6 shrink-0 text-primary" />
          <h1 className="min-w-0 break-words text-2xl font-bold">Cybersecurity Quiz</h1>
          <Badge variant="secondary">{difficulty}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">
            Score: {score.correct}/{score.total}
          </span>
          <Button variant="ghost" size="sm" onClick={() => setEnded(true)}>
            <Flag className="h-4 w-4" /> End quiz
          </Button>
          <Button variant="ghost" size="sm" onClick={reset}>
            <RotateCcw className="h-4 w-4" /> Change
          </Button>
        </div>
      </div>

      {usedFallback && (
        <p className="text-xs text-muted-foreground">AI unavailable, using practice bank</p>
      )}

      {error && (
        <Card>
          <CardContent className="space-y-3 p-6 text-center">
            <p className="text-sm text-muted-foreground">
              Couldn't load questions. Please try again.
            </p>
            <Button onClick={() => fetchBatch(asked.slice(-20))} className="w-full sm:w-auto">
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {(mutation.isPending || (!question && !error)) && (
        <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Generating question…
        </div>
      )}

      {question && (
        <Card>
          <CardHeader>
            <CardTitle className="min-w-0 break-words [overflow-wrap:anywhere] text-lg leading-snug">
              {question.question}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              {question.options.map((option, i) => {
                const isCorrect = i === question.correctIndex;
                const isPicked = i === selected;
                let cls = "border-input hover:bg-accent";
                if (answered) {
                  if (isCorrect) cls = "border-green-500 bg-green-500/10";
                  else if (isPicked) cls = "border-destructive bg-destructive/10";
                  else cls = "border-input opacity-70";
                }
                return (
                  <button
                    key={i}
                    type="button"
                    disabled={answered}
                    onClick={() => choose(i)}
                    className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:cursor-default ${cls}`}
                  >
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      {option}
                    </span>
                    {answered && isCorrect && (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-green-500" />
                    )}
                    {answered && isPicked && !isCorrect && (
                      <XCircle className="h-4 w-4 shrink-0 text-destructive" />
                    )}
                  </button>
                );
              })}
            </div>

            {answered && (
              <div className="space-y-4">
                <div className="min-w-0 break-words [overflow-wrap:anywhere] rounded-lg border bg-muted/40 p-3 text-sm">
                  <span className="font-medium">
                    {selected === question.correctIndex ? "Correct! " : "Not quite. "}
                  </span>
                  {question.explanation}
                </div>
                <Button onClick={next} className="w-full sm:w-auto">
                  <ArrowRight className="h-4 w-4" />
                  Next Question
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

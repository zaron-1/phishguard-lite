import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Headphones, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import {
  AudioFollowController,
  followSentenceIfNeeded,
  jumpToSentence,
  readFollowAlongPreference,
  writeFollowAlongPreference,
} from "@/lib/academy/audio-follow";
import { chunkBySentences, type LessonOutline } from "@/lib/academy/lesson-builder";

interface Props {
  lessonId: string;
  text: string; // full lesson content (markdown stripped)
  outline?: LessonOutline;
  estimatedMinutes: number;
}

/** New shape is backwards compatible with the old `{ sentence: number }` value. */
interface SavedPosition {
  sentence: number;
  word?: number;
  rate?: number;
}

interface WordSpan {
  start: number;
  end: number;
}

const FALLBACK_MESSAGE = "Audio needs Chrome or Edge with a voice installed";
const RATES = [0.75, 1, 1.25, 1.5, 2, 3] as const;
const EMPTY_WORDS: WordSpan[] = [];
const WORD_HIGHLIGHT_CLASS = "audio-word-active";

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\w\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Find the sentence that actually introduces a section (headings lose their # in audio text). */
function findHeadingSentence(title: string, sentences: readonly string[], from: number): number {
  const needle = normalizeText(title);
  if (!needle || sentences.length === 0) return -1;

  const candidates: Array<{ index: number; text: string }> = [];
  for (let i = from; i < sentences.length; i++) {
    candidates.push({ index: i, text: normalizeText(sentences[i] ?? "") });
  }

  const exact = candidates.find((candidate) => candidate.text === needle);
  if (exact) return exact.index;

  // Headings are short; avoid matching a passing mention inside a body paragraph.
  const short = candidates.filter((candidate) => candidate.text.length <= needle.length + 24);
  const includes = short.find((candidate) => candidate.text.includes(needle));
  if (includes) return includes.index;

  const tokens = needle.split(" ").filter((token) => token.length > 2);
  if (tokens.length === 0) return -1;
  let best = -1;
  let bestScore = 0;
  for (const candidate of short) {
    const score = tokens.filter((token) => candidate.text.includes(token)).length / tokens.length;
    if (score > bestScore) {
      bestScore = score;
      best = candidate.index;
    }
  }
  return bestScore >= 0.6 ? best : -1;
}

interface SentenceRowProps {
  sentence: string;
  index: number;
  state: "active" | "past" | "future";
  activeWord: number;
  words: WordSpan[];
  registerRef: (index: number, element: HTMLSpanElement | null) => void;
  registerWordRef: (
    sentenceIndex: number,
    wordIndex: number,
    element: HTMLSpanElement | null,
  ) => void;
}

/** Memoised so a sentence change only updates the affected transcript rows. */
const SentenceRow = memo(function SentenceRow({
  sentence,
  index,
  state,
  activeWord,
  words,
  registerRef,
  registerWordRef,
}: SentenceRowProps) {
  const setRef = useCallback(
    (element: HTMLSpanElement | null) => registerRef(index, element),
    [index, registerRef],
  );

  let content: ReactNode = sentence;
  if (state === "active") {
    const parts: ReactNode[] = [];
    let cursor = 0;
    words.forEach((span, wordIndex) => {
      if (span.start > cursor) parts.push(sentence.slice(cursor, span.start));
      const wordText = sentence.slice(span.start, span.end);
      parts.push(
        <span
          key={`word-${wordIndex}`}
          ref={(element) => registerWordRef(index, wordIndex, element)}
          className={
            wordIndex === activeWord
              ? `${WORD_HIGHLIGHT_CLASS} rounded bg-primary/40 font-semibold text-foreground`
              : undefined
          }
        >
          {wordText}
        </span>,
      );
      cursor = span.end;
    });
    if (cursor < sentence.length) parts.push(sentence.slice(cursor));
    content = parts;
  }

  const className =
    state === "active"
      ? "rounded bg-primary/15 text-foreground"
      : state === "past"
        ? "text-muted-foreground"
        : "";

  return (
    <span ref={setRef} className={className}>
      {content}{" "}
    </span>
  );
});

export function LessonAudio({ lessonId, text, outline, estimatedMinutes }: Props) {
  const { user, loading: authLoading } = useAuth();
  const sentences = useMemo(() => chunkBySentences(text), [text]);
  const storageKey = `phishguard:academy:audio:${lessonId}`;

  /**
   * Global char-offset index over the concatenation of spoken sentences.
   * A boundary's charIndex is relative to its utterance (one sentence, possibly
   * sliced when resuming), so it must be rebased before looking up the word.
   */
  const { sentenceOffsets, sentenceWords } = useMemo(() => {
    const offsets: number[] = [];
    const perSentence: WordSpan[][] = [];
    let cursor = 0;
    for (const sentence of sentences) {
      offsets.push(cursor);
      const spans: WordSpan[] = [];
      const re = /[A-Za-z0-9']+/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(sentence)) !== null) {
        spans.push({ start: match.index, end: match.index + match[0].length });
      }
      perSentence.push(spans);
      cursor += sentence.length;
    }
    return { sentenceOffsets: offsets, sentenceWords: perSentence };
  }, [sentences]);

  const [current, setCurrent] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [rate, setRate] = useState(1);
  const [fallback, setFallback] = useState(false);
  const [followAlong, setFollowAlong] = useState(true);
  const [showJump, setShowJump] = useState(false);

  const sentenceRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const wordRefs = useRef<Array<Array<HTMLSpanElement | null>>>([]);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const currentRef = useRef(0);
  const activeWordRef = useRef(0);
  const rateRef = useRef(1);
  const speakingRef = useRef(false);
  const cancelRef = useRef(false);
  const generationRef = useRef(0);
  const speakTimerRef = useRef<number | null>(null);
  const followControllerRef = useRef(new AudioFollowController());
  const followTimerRef = useRef<number | null>(null);
  const visibilityFrameRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const maybeFollowRef = useRef<() => void>(() => {});
  const lastSavedRef = useRef("");
  const boundarySeenRef = useRef(false);

  useEffect(() => {
    if (authLoading) return;
    const savedPreference = readFollowAlongPreference(user?.id ?? null, () => window.localStorage);
    followControllerRef.current.setEnabled(savedPreference);
    setFollowAlong(savedPreference);
  }, [authLoading, user?.id]);

  // Detect speechSynthesis support and installed voices within 3 seconds.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("speechSynthesis" in window)) {
      setFallback(true);
      return;
    }
    let done = false;
    const check = () => {
      if (done) return;
      if (window.speechSynthesis.getVoices().length > 0) {
        done = true;
        setFallback(false);
      }
    };
    check();
    window.speechSynthesis.onvoiceschanged = check;
    const timer = window.setTimeout(() => {
      if (!done) {
        done = true;
        setFallback(true);
      }
    }, 3000);
    return () => {
      done = true;
      window.clearTimeout(timer);
      if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  useEffect(() => {
    currentRef.current = current;
  }, [current]);
  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);
  useEffect(() => {
    speakingRef.current = speaking;
  }, [speaking]);

  const clearFollowTimer = useCallback(() => {
    if (followTimerRef.current !== null) {
      window.clearTimeout(followTimerRef.current);
      followTimerRef.current = null;
    }
  }, []);

  const requestVisibilityCheck = useCallback(() => {
    if (typeof window === "undefined" || visibilityFrameRef.current !== null) return;
    visibilityFrameRef.current = window.requestAnimationFrame(() => {
      visibilityFrameRef.current = null;
      const element = sentenceRefs.current[currentRef.current];
      const transcript = transcriptRef.current;
      if (!element || !transcript) return;

      const sentenceRect = element.getBoundingClientRect();
      const transcriptRect = transcript.getBoundingClientRect();
      const visibleTop = Math.max(0, transcriptRect.top);
      const visibleBottom = Math.min(window.innerHeight, transcriptRect.bottom);
      const outOfView =
        visibleBottom <= visibleTop ||
        sentenceRect.bottom <= visibleTop ||
        sentenceRect.top >= visibleBottom;
      setShowJump(outOfView);
    });
  }, []);

  const isSentenceOutOfView = useCallback((index: number) => {
    const element = sentenceRefs.current[index];
    const transcript = transcriptRef.current;
    if (!element || !transcript || typeof window === "undefined") return false;

    const sentenceRect = element.getBoundingClientRect();
    const transcriptRect = transcript.getBoundingClientRect();
    const visibleTop = Math.max(0, transcriptRect.top);
    const visibleBottom = Math.min(window.innerHeight, transcriptRect.bottom);
    return (
      visibleBottom <= visibleTop ||
      sentenceRect.bottom <= visibleTop ||
      sentenceRect.top >= visibleBottom
    );
  }, []);

  const tryAutoFollow = useCallback(() => {
    if (!speakingRef.current) return;
    const sentence = currentRef.current;
    const controller = followControllerRef.current;
    const followed = followSentenceIfNeeded(
      controller,
      sentence,
      Date.now(),
      () => isSentenceOutOfView(sentence),
      () => {
        sentenceRefs.current[sentence]?.scrollIntoView({
          behavior: "instant",
          block: "nearest",
        });
      },
    );
    if (followed) {
      requestVisibilityCheck();
    }
  }, [isSentenceOutOfView, requestVisibilityCheck]);

  useEffect(() => {
    maybeFollowRef.current = tryAutoFollow;
  }, [tryAutoFollow]);

  const scheduleFollowCheck = useCallback(() => {
    clearFollowTimer();
    const controller = followControllerRef.current;
    if (!speakingRef.current || !controller.enabled || controller.interacting) return;

    const remaining = controller.cooldownRemaining(Date.now());
    if (remaining === 0) {
      maybeFollowRef.current();
      return;
    }
    followTimerRef.current = window.setTimeout(() => {
      followTimerRef.current = null;
      maybeFollowRef.current();
    }, remaining);
  }, [clearFollowTimer]);

  const setFollowInteraction = useCallback(
    (interacting: boolean) => {
      followControllerRef.current.setInteracting(interacting);
      if (interacting) clearFollowTimer();
      else scheduleFollowCheck();
    },
    [clearFollowTimer, scheduleFollowCheck],
  );

  const setFollowPreference = useCallback(
    (enabled: boolean) => {
      followControllerRef.current.setEnabled(enabled);
      setFollowAlong(enabled);
      writeFollowAlongPreference(user?.id ?? null, enabled, () => window.localStorage);
      if (enabled) scheduleFollowCheck();
      else clearFollowTimer();
    },
    [clearFollowTimer, scheduleFollowCheck, user?.id],
  );

  const disableFollowForUserAction = useCallback(() => {
    const controller = followControllerRef.current;
    const wasEnabled = controller.enabled;
    controller.noteManualScroll(Date.now());
    clearFollowTimer();
    if (wasEnabled) {
      setFollowAlong(false);
      writeFollowAlongPreference(user?.id ?? null, false, () => window.localStorage);
    }
    requestVisibilityCheck();
  }, [clearFollowTimer, requestVisibilityCheck, user?.id]);

  useEffect(() => {
    requestVisibilityCheck();
    scheduleFollowCheck();
  }, [current, followAlong, requestVisibilityCheck, scheduleFollowCheck, speaking]);

  useEffect(() => () => clearFollowTimer(), [clearFollowTimer]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("scroll", requestVisibilityCheck, true);
    window.addEventListener("resize", requestVisibilityCheck);
    return () => {
      window.removeEventListener("scroll", requestVisibilityCheck, true);
      window.removeEventListener("resize", requestVisibilityCheck);
      if (visibilityFrameRef.current !== null) {
        window.cancelAnimationFrame(visibilityFrameRef.current);
      }
    };
  }, [requestVisibilityCheck]);

  useEffect(() => {
    if (!speaking) return;
    const onWheel = () => disableFollowForUserAction();
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key === " " ||
        event.key === "PageUp" ||
        event.key === "PageDown"
      ) {
        disableFollowForUserAction();
      }
    };
    const onTouchStart = () => setFollowInteraction(true);
    const onTouchMove = () => disableFollowForUserAction();
    const onTouchEnd = () => setFollowInteraction(false);
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      pointerStartRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const onPointerMove = (event: PointerEvent) => {
      const start = pointerStartRef.current;
      if (!start || start.id !== event.pointerId) return;
      if (Math.abs(event.clientX - start.x) + Math.abs(event.clientY - start.y) < 6) return;
      pointerStartRef.current = null;
      setFollowInteraction(true);
      disableFollowForUserAction();
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (pointerStartRef.current?.id === event.pointerId) pointerStartRef.current = null;
      if (followControllerRef.current.interacting) setFollowInteraction(false);
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
    };
  }, [disableFollowForUserAction, setFollowInteraction, speaking]);

  /** Invalidate every callback belonging to the current utterance. */
  const cancelSpeech = useCallback(() => {
    generationRef.current += 1;
    cancelRef.current = true;
    if (speakTimerRef.current !== null) {
      window.clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    void window.speechSynthesis.getVoices();
    return () => {
      cancelSpeech();
    };
  }, [cancelSpeech]);

  // Lesson change (or first mount): cancel in-flight speech and resume from storage.
  useEffect(() => {
    cancelSpeech();
    setSpeaking(false);
    speakingRef.current = false;
    followControllerRef.current.resetSentences();
    boundarySeenRef.current = false;

    let idx = 0;
    let word = 0;
    let savedRate = 1;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as SavedPosition;
        idx = clamp(Number(saved.sentence) || 0, 0, sentences.length - 1);
        const maxWord = sentenceWords[idx]?.length ?? 0;
        word = clamp(Number(saved.word) || 0, 0, Math.max(0, maxWord - 1));
        const parsedRate = Number(saved.rate);
        if (RATES.includes(parsedRate as (typeof RATES)[number])) savedRate = parsedRate;
        lastSavedRef.current = raw;
      }
    } catch {
      /* ignore invalid saved position */
    }
    setCurrent(idx);
    currentRef.current = idx;
    const previousWord = activeWordRef.current;
    wordRefs.current[idx]?.[previousWord]?.classList.remove(WORD_HIGHLIGHT_CLASS);
    wordRefs.current[idx]?.[word]?.classList.add(WORD_HIGHLIGHT_CLASS);
    activeWordRef.current = word;
    setRate(savedRate);
    rateRef.current = savedRate;
  }, [storageKey, sentences, sentenceWords, cancelSpeech]);

  const savePosition = useCallback(
    (idx: number, word = 0, nextRate = rateRef.current) => {
      try {
        const payload = JSON.stringify({
          sentence: Math.max(0, Math.floor(idx)),
          word: Math.max(0, Math.floor(word)),
          rate: nextRate,
        } satisfies SavedPosition);
        if (payload === lastSavedRef.current) return;
        window.localStorage.setItem(storageKey, payload);
        lastSavedRef.current = payload;
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey],
  );

  const registerRef = useCallback((index: number, element: HTMLSpanElement | null) => {
    sentenceRefs.current[index] = element;
  }, []);

  const registerWordRef = useCallback(
    (sentenceIndex: number, wordIndex: number, element: HTMLSpanElement | null) => {
      const words = wordRefs.current[sentenceIndex] ?? (wordRefs.current[sentenceIndex] = []);
      words[wordIndex] = element;
    },
    [],
  );

  const updateWordHighlight = useCallback((sentence: number, word: number) => {
    const words = wordRefs.current[sentence];
    words?.[activeWordRef.current]?.classList.remove(WORD_HIGHLIGHT_CLASS);
    words?.[word]?.classList.add(WORD_HIGHLIGHT_CLASS);
  }, []);

  const focusSentence = useCallback(
    (idx: number, word: number) => {
      const i = clamp(idx, 0, sentences.length - 1);
      const previousSentence = currentRef.current;
      const w = Math.max(0, Math.floor(word));
      if (previousSentence === i) updateWordHighlight(i, w);
      if (currentRef.current !== i) {
        currentRef.current = i;
        setCurrent(i);
      }
      activeWordRef.current = w;
      savePosition(i, w, rateRef.current);
    },
    [sentences.length, savePosition, updateWordHighlight],
  );

  /** Map a rebased boundary charIndex (and optional charLength) to a word. */
  const findWord = useCallback(
    (absolute: number, charLength = 0) => {
      let low = 0;
      let high = sentenceOffsets.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if ((sentenceOffsets[mid] ?? 0) <= absolute) low = mid + 1;
        else high = mid - 1;
      }
      const sentenceIndex = clamp(high, 0, sentenceOffsets.length - 1);
      const words = sentenceWords[sentenceIndex] ?? EMPTY_WORDS;
      const end = absolute + (charLength > 0 ? charLength : 1);
      for (let i = 0; i < words.length; i++) {
        const span = words[i]!;
        if (span.end > absolute && span.start < end) return { sentence: sentenceIndex, word: i };
      }
      for (let i = 0; i < words.length; i++) {
        if (words[i]!.start >= absolute) return { sentence: sentenceIndex, word: i };
      }
      return { sentence: sentenceIndex, word: Math.max(0, words.length - 1) };
    },
    [sentenceOffsets, sentenceWords],
  );

  const speakFrom = useCallback(
    (start: number, word?: number) => {
      if (
        fallback ||
        typeof window === "undefined" ||
        !("speechSynthesis" in window) ||
        sentences.length === 0
      ) {
        window.alert(FALLBACK_MESSAGE);
        return;
      }
      cancelSpeech();
      const generation = generationRef.current;
      cancelRef.current = false;
      const from = clamp(start, 0, sentences.length - 1);
      const startWord = Math.max(0, Math.floor(word ?? 0));
      setSpeaking(true);
      speakingRef.current = true;

      const alive = () =>
        generation === generationRef.current && !cancelRef.current && speakingRef.current;

      const speakOne = (index: number, wordOffset: number) => {
        if (!alive() || index >= sentences.length) {
          if (generation === generationRef.current) {
            setSpeaking(false);
            speakingRef.current = false;
          }
          return;
        }

        const sentence = sentences[index] ?? "";
        const words = sentenceWords[index] ?? EMPTY_WORDS;
        const fromSpan =
          wordOffset > 0 && wordOffset < words.length ? words[wordOffset] : undefined;
        const sliceStart = fromSpan ? fromSpan.start : 0;
        const spokenText = sliceStart > 0 ? sentence.slice(sliceStart) : sentence;
        if (!spokenText.trim()) {
          speakOne(index + 1, 0);
          return;
        }

        const utterance = new SpeechSynthesisUtterance(spokenText);
        utterance.rate = rateRef.current;
        let ended = false;

        utterance.onstart = () => {
          if (!alive()) return;
          // Without boundary support there is no word-level resume point.
          focusSentence(index, boundarySeenRef.current ? wordOffset : 0);
        };
        utterance.onboundary = (event) => {
          if (!alive() || (event.name && event.name !== "word")) return;
          boundarySeenRef.current = true;
          const charIndex = typeof event.charIndex === "number" ? event.charIndex : 0;
          const charLength =
            (event as SpeechSynthesisEvent & { charLength?: number }).charLength ?? 0;
          const located = findWord(
            (sentenceOffsets[index] ?? 0) + sliceStart + charIndex,
            charLength,
          );
          if (located.sentence !== index) return; // stale boundary from a cancelled utterance
          focusSentence(index, located.word);
        };
        utterance.onend = () => {
          if (ended) return;
          ended = true;
          if (!alive()) return;
          focusSentence(index + 1, 0);
          speakOne(index + 1, 0);
        };
        utterance.onerror = (event) => {
          if (ended || !alive()) return;
          if (event.error === "interrupted" || event.error === "canceled") return;
          setSpeaking(false);
          speakingRef.current = false;
        };
        window.speechSynthesis.speak(utterance);
      };

      // Chrome can drop a speak() issued immediately after cancel(), so defer it.
      speakTimerRef.current = window.setTimeout(() => {
        speakTimerRef.current = null;
        speakOne(from, startWord);
      }, 40);
    },
    [fallback, sentences, sentenceWords, sentenceOffsets, findWord, focusSentence, cancelSpeech],
  );

  const stop = useCallback(() => {
    savePosition(currentRef.current, activeWordRef.current, rateRef.current);
    cancelSpeech();
    setSpeaking(false);
    speakingRef.current = false;
  }, [savePosition, cancelSpeech]);

  const goTo = useCallback(
    (idx: number, word = 0) => {
      const target = clamp(idx, 0, sentences.length - 1);
      const nextWord = Math.max(0, Math.floor(word));
      disableFollowForUserAction();
      focusSentence(target, nextWord);
      sentenceRefs.current[target]?.scrollIntoView({
        behavior: "instant",
        block: "nearest",
      });
      followControllerRef.current.markAutoFollowed(target);
      requestVisibilityCheck();
      if (speakingRef.current) speakFrom(target, nextWord);
    },
    [
      sentences.length,
      disableFollowForUserAction,
      focusSentence,
      requestVisibilityCheck,
      speakFrom,
    ],
  );

  const sectionStarts = useMemo(() => {
    const sections = outline?.sections ?? [];
    if (sections.length === 0 || sentences.length === 0) return [] as number[];
    let from = 0;
    return sections.map((section, index) => {
      const found = findHeadingSentence(section.title, sentences, from);
      const fallbackIndex = clamp(
        Math.round((index / sections.length) * sentences.length),
        0,
        sentences.length - 1,
      );
      const target = found >= 0 ? found : fallbackIndex;
      from = Math.min(sentences.length, target + 1);
      return target;
    });
  }, [outline, sentences]);

  const sectionLabel = useMemo(() => {
    const sections = outline?.sections ?? [];
    if (sections.length === 0 || sectionStarts.length === 0) return "";
    let title = sections[0]?.title ?? "";
    for (let i = 0; i < sectionStarts.length; i++) {
      if ((sectionStarts[i] ?? 0) <= current) title = sections[i]?.title ?? title;
    }
    return title.replace(/\(.*\)/, "").trim();
  }, [outline, sectionStarts, current]);

  const changeRate = (next: number) => {
    rateRef.current = next;
    setRate(next);
    savePosition(currentRef.current, activeWordRef.current, next);
    if (speakingRef.current) speakFrom(currentRef.current, activeWordRef.current);
  };

  const total = sentences.length;
  const progress = total > 0 ? ((current + 1) / total) * 100 : 0;
  const remainingMinutes = Math.max(
    0,
    Math.ceil((((total - current - 1) / Math.max(1, total)) * estimatedMinutes) / rate),
  );

  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <Headphones className="h-4 w-4 text-primary" />
          <span className="font-medium">Read aloud</span>
          <span className="text-muted-foreground">
            ~{estimatedMinutes} min read / audio at 150 wpm
          </span>
          {rate !== 1 && (
            <span className="text-muted-foreground">
              ≈{Math.max(1, Math.round(estimatedMinutes / rate))} min at {rate}×
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor={`rate-${lessonId}`}>
            Speed
          </label>
          <select
            id={`rate-${lessonId}`}
            value={rate}
            onChange={(event) => changeRate(Number(event.target.value))}
            className="rounded-md border bg-background px-2 py-1 text-xs"
          >
            {RATES.map((option) => (
              <option key={option} value={option}>
                {option}×
              </option>
            ))}
          </select>
        </div>
      </div>

      {fallback && (
        <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          {FALLBACK_MESSAGE}
        </p>
      )}

      <div className="space-y-1">
        <div
          role="progressbar"
          aria-label="Lesson audio progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={Math.min(current + 1, total)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${progress}%` }}
          />
        </div>
        <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span>
            Sentence {Math.min(current + 1, total)} of {total}
          </span>
          <span>·</span>
          <span>
            ~{remainingMinutes} min left at {rate}×
          </span>
          {sectionLabel && (
            <>
              <span>·</span>
              <span>{sectionLabel}</span>
            </>
          )}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => (speaking ? stop() : speakFrom(current, activeWordRef.current))}
          disabled={fallback}
        >
          {speaking ? <Pause className="mr-1.5 h-4 w-4" /> : <Play className="mr-1.5 h-4 w-4" />}
          {speaking ? "Pause" : "Read"}
        </Button>
        <Button size="sm" variant="outline" disabled={fallback} onClick={() => goTo(current - 1)}>
          <SkipBack className="mr-1.5 h-4 w-4" /> Previous
        </Button>
        <Button size="sm" variant="outline" disabled={fallback} onClick={() => goTo(current + 1)}>
          <SkipForward className="mr-1.5 h-4 w-4" /> Next
        </Button>
        <Button
          size="sm"
          variant={followAlong ? "secondary" : "outline"}
          aria-pressed={followAlong}
          onClick={() => setFollowPreference(!followAlong)}
        >
          Follow along: {followAlong ? "On" : "Off"}
        </Button>
      </div>

      {outline && outline.sections.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {outline.sections.map((section, i) => (
            <Button
              key={section.title}
              size="sm"
              variant="ghost"
              onClick={() => goTo(sectionStarts[i] ?? i)}
            >
              {i + 1}. {section.title.replace(/\(.*\)/, "").trim()}
            </Button>
          ))}
        </div>
      )}

      <div
        ref={transcriptRef}
        onScroll={requestVisibilityCheck}
        className="max-h-64 overflow-y-auto rounded-md bg-muted/40 p-3 text-sm leading-relaxed"
      >
        {sentences.map((sentence, i) => (
          <SentenceRow
            key={i}
            sentence={sentence}
            index={i}
            state={i === current ? "active" : i < current ? "past" : "future"}
            activeWord={i === current ? activeWordRef.current : -1}
            words={sentenceWords[i] ?? EMPTY_WORDS}
            registerRef={registerRef}
            registerWordRef={registerWordRef}
          />
        ))}
      </div>
      {showJump && (
        <Button
          type="button"
          size="sm"
          className="fixed bottom-5 right-5 z-50 shadow-lg"
          onClick={() => {
            const sentence = currentRef.current;
            const jumped = jumpToSentence(followControllerRef.current, sentence, () => {
              sentenceRefs.current[sentence]?.scrollIntoView({
                behavior: "instant",
                block: "nearest",
              });
            });
            if (!jumped) return;
            setFollowAlong(true);
            writeFollowAlongPreference(user?.id ?? null, true, () => window.localStorage);
            clearFollowTimer();
            requestVisibilityCheck();
          }}
        >
          Jump to current sentence
        </Button>
      )}
    </div>
  );
}

export { FALLBACK_MESSAGE };

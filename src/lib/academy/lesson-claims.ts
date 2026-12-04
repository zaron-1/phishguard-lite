/* ================================================================
   Draft-claim and start-decision logic for progressive lessons.
   Pure module: no server, auth, or network imports, so it can be
   exercised by the offline tests with an injected draft store.
   ================================================================ */

import type { LessonContent } from "./generate.server.ts";
import {
  DRAFT_LOCK_MS,
  MAX_ACTIVE_DRAFTS,
  countActiveDrafts,
  hasFreshOtherDraft,
  hasOutline,
  isDraftActive,
  type DraftLike,
  type DraftSection,
  type LessonOutline,
} from "./lesson-builder.ts";

const START_ERROR_MESSAGE = "Couldn't start the lesson. Try again";
const DRAFT_TABLE = "academy_lesson_drafts";

/** Base for errors that already have a safe, user-facing message. */
class LessonStartFailure extends Error {}

export class LessonStartError extends LessonStartFailure {
  constructor(message = START_ERROR_MESSAGE) {
    super(message);
    this.name = "LessonStartError";
  }
}

export class LessonLimitError extends LessonStartFailure {
  constructor() {
    super("Finish the lessons you started first.");
    this.name = "LessonLimitError";
  }
}

/**
 * Server-side logging is intentionally limited to the error type and code.
 * Messages, tokens, keys, and row contents are never logged.
 */
export function logLessonStartError(error: unknown): void {
  const value = (error ?? {}) as { name?: unknown; code?: unknown };
  const type = typeof value.name === "string" ? value.name : "UnknownError";
  const code =
    typeof value.code === "string" || typeof value.code === "number" ? value.code : "unknown";
  console.error("[academy] lesson start failed", { type, code });
}

/** Convert any unexpected failure into a real error state (never "waiting"). */
export function startError(error: unknown): LessonStartError {
  logLessonStartError(error);
  return new LessonStartError();
}

/** A bad lesson id, user id, or claim token is an error, not a lock. */
function invalidKeyError(): LessonStartError {
  return startError({ name: "InvalidKeyError", code: "invalid_argument" });
}

function assertKey(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length === 0) throw invalidKeyError();
}

export type LessonStart =
  | { kind: "cached"; lesson: LessonContent }
  | {
      kind: "resume";
      draft: {
        lessonId: string;
        outline: LessonOutline;
        sections: DraftSection[];
        writing: boolean;
      };
    }
  | { kind: "waiting" };

/** Remove building drafts for this lesson older than one hour. */
async function cleanupStaleDrafts(admin: any, lessonId: string, now: number): Promise<void> {
  const cutoff = new Date(now - 3_600_000).toISOString();
  const { error } = await admin
    .from(DRAFT_TABLE)
    .delete()
    .eq("lesson_id", lessonId)
    .eq("status", "building")
    .lt("updated_at", cutoff);
  if (error) throw startError(error);
}

/** DB-based cap: at most MAX_ACTIVE_DRAFTS active building drafts per user. */
async function assertDraftCap(admin: any, userId: string, now: number): Promise<void> {
  const cutoff = new Date(now - DRAFT_LOCK_MS).toISOString();
  const { data, error } = await admin
    .from(DRAFT_TABLE)
    .select("lesson_id, user_id, status, error, updated_at")
    .eq("user_id", userId)
    .gt("updated_at", cutoff);
  if (error) throw startError(error);
  if (countActiveDrafts((data ?? []) as DraftLike[], userId, now) >= MAX_ACTIVE_DRAFTS) {
    throw new LessonLimitError();
  }
}

/**
 * Atomically claim a draft using the error column as a claim token.
 * Every failure (insert, read, takeover) is an error — never "waiting".
 */
export async function claimDraft(
  admin: any,
  lessonId: string,
  userId: string,
  token: string,
  now = Date.now(),
): Promise<DraftLike> {
  assertKey(lessonId);
  assertKey(userId);
  assertKey(token);

  const inserted = await admin.from(DRAFT_TABLE).upsert(
    {
      lesson_id: lessonId,
      user_id: userId,
      outline: [],
      sections: [],
      status: "claiming",
      error: token,
    },
    { onConflict: "lesson_id,user_id", ignoreDuplicates: true },
  );
  if (inserted?.error) throw startError(inserted.error);

  const { data: row, error: readError } = await admin
    .from(DRAFT_TABLE)
    .select("*")
    .eq("lesson_id", lessonId)
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) throw startError(readError);
  // Upsert succeeded but produced no readable row: the claim did not happen.
  if (!row) throw startError({ name: "ClaimFailedError", code: "insert_failed" });

  const draft = row as DraftLike;
  if (draft.error === token && draft.status === "claiming") return draft;

  if (!isDraftActive(draft.updated_at, now) && draft.status === "claiming") {
    // Take over a stale claim atomically, keyed on the previous token.
    const { data: updated, error: updateError } = await admin
      .from(DRAFT_TABLE)
      .update({ error: token })
      .eq("lesson_id", lessonId)
      .eq("user_id", userId)
      .eq("status", "claiming")
      .eq("error", draft.error)
      .select()
      .maybeSingle();
    if (updateError) throw startError(updateError);
    if (updated) return updated as DraftLike;
  }

  throw startError({ name: "ClaimFailedError", code: "claim_unavailable" });
}

/** Best-effort cleanup of only our own failed claim. Never touches lessons. */
async function releaseClaim(
  admin: any,
  lessonId: string,
  userId: string,
  token: string,
): Promise<void> {
  try {
    await admin
      .from(DRAFT_TABLE)
      .delete()
      .eq("lesson_id", lessonId)
      .eq("user_id", userId)
      .eq("status", "claiming")
      .eq("error", token);
  } catch {
    // Deliberately silent: this path must not log the token.
  }
}

export type StartLessonDeps = {
  admin: any;
  lessonId: string;
  userId: string;
  writeOutline: (context: { titles: string[]; takeaways: string[] }) => Promise<LessonOutline>;
  outlineContext?: () => Promise<{ titles: string[]; takeaways: string[] }>;
  now?: number;
};

/** Decide how a lesson start proceeds after the cache check. */
export async function startLessonWithDrafts(deps: StartLessonDeps): Promise<LessonStart> {
  assertKey(deps.lessonId);
  assertKey(deps.userId);
  const now = deps.now ?? Date.now();
  const token = `${deps.userId}:${Math.random().toString(36).slice(2)}`;

  try {
    await cleanupStaleDrafts(deps.admin, deps.lessonId, now);

    const { data: drafts, error: draftsError } = await deps.admin
      .from(DRAFT_TABLE)
      .select("*")
      .eq("lesson_id", deps.lessonId);
    if (draftsError) throw startError(draftsError);
    const all = (drafts ?? []) as DraftLike[];
    const mine = all.find((draft) => draft.user_id === deps.userId);

    if (mine && hasOutline(mine) && mine.status !== "claiming") {
      // Same user resumes — active or abandoned. No block, no AI call.
      const sections = ((mine as any).sections as unknown as DraftSection[]) ?? [];
      const writing =
        mine.status === "building" && sections.length > 0 && isDraftActive(mine.updated_at, now);
      return {
        kind: "resume",
        draft: {
          lessonId: deps.lessonId,
          outline: mine.outline as unknown as LessonOutline,
          sections,
          writing,
        },
      };
    }

    // Waiting is only ever returned for a fresh draft owned by someone else.
    if (hasFreshOtherDraft(all, deps.userId, now)) return { kind: "waiting" };

    await assertDraftCap(deps.admin, deps.userId, now);

    const claimed = await claimDraft(deps.admin, deps.lessonId, deps.userId, token, now);

    let outline: LessonOutline;
    let sections: DraftSection[] = [];
    if (hasOutline(claimed)) {
      outline = claimed.outline as unknown as LessonOutline;
      sections = ((claimed as any).sections as unknown as DraftSection[]) ?? [];
    } else {
      const context = deps.outlineContext
        ? await deps.outlineContext()
        : { titles: [] as string[], takeaways: [] as string[] };
      outline = await deps.writeOutline(context);
    }

    const { error: updateError } = await deps.admin
      .from(DRAFT_TABLE)
      .update({ outline, status: "building", error: null })
      .eq("lesson_id", deps.lessonId)
      .eq("user_id", deps.userId);
    if (updateError) throw startError(updateError);

    const writing = sections.length > 0 && isDraftActive(claimed.updated_at, now);
    return {
      kind: "resume",
      draft: { lessonId: deps.lessonId, outline, sections, writing },
    };
  } catch (error) {
    // If we held a claim when something failed, free it so Retry can reclaim.
    await releaseClaim(deps.admin, deps.lessonId, deps.userId, token);
    if (error instanceof LessonStartFailure) throw error;
    throw startError(error);
  }
}

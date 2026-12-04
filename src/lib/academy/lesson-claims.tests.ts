/* ================================================================
   Draft claims / lesson-start offline tests. Run with:
     node --experimental-strip-types src/lib/academy/lesson-claims.tests.ts
   ================================================================ */

import {
  LessonStartError,
  claimDraft,
  startLessonWithDrafts,
  type LessonStart,
} from "./lesson-claims.ts";
import type { LessonOutline } from "./lesson-builder.ts";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed++;
    console.log(`PASS  | ${name}`);
  } else {
    failed++;
    console.log(`FAIL  | ${name}${detail ? " — " + detail : ""}`);
  }
}

const LESSON = "lesson-1";
const USER = "user-1";
const OTHER = "user-2";

type Row = {
  lesson_id: string;
  user_id: string;
  outline: unknown;
  sections: unknown;
  status: string;
  error: string | null;
  updated_at: string;
};

const key = (lessonId: string, userId: string) => `${lessonId}\u0000${userId}`;

/** In-memory stand-in for the Supabase draft table used by the server code. */
class FakeDraftStore {
  rows = new Map<string, Row>();
  upsertError: { name: string; code: string } | null = null;
  readError: { name: string; code: string } | null = null;
  updateError: { name: string; code: string } | null = null;
  dropAfterUpsert = false;
  claimAttempts = 0;

  seed(row: Partial<Row>) {
    const full: Row = {
      lesson_id: LESSON,
      user_id: USER,
      outline: [],
      sections: [],
      status: "building",
      error: null,
      updated_at: new Date().toISOString(),
      ...row,
    };
    this.rows.set(key(full.lesson_id, full.user_id), full);
    return full;
  }

  from(table: string) {
    if (table !== "academy_lesson_drafts") throw new Error(`unexpected table: ${table}`);
    return new Query(this);
  }

  upsert(row: Row) {
    this.claimAttempts++;
    if (this.upsertError) return { error: this.upsertError };
    if (!this.dropAfterUpsert) this.rows.set(key(row.lesson_id, row.user_id), { ...row });
    return { error: null };
  }
}

type Filter = { column: string; op: "eq" | "lt" | "gt"; value: any };

class Query {
  private operation: "select" | "update" | "delete" | "upsert" | null = null;
  private filters: Filter[] = [];
  private payload: any;
  private single = false;
  private readonly store: FakeDraftStore;

  constructor(store: FakeDraftStore) {
    this.store = store;
  }

  upsert(payload: any) {
    this.operation = "upsert";
    this.payload = payload;
    return this;
  }

  select() {
    if (!this.operation) this.operation = "select";
    return this;
  }

  update(payload: any) {
    this.operation = "update";
    this.payload = payload;
    return this;
  }

  delete() {
    this.operation = "delete";
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, op: "eq", value });
    return this;
  }

  lt(column: string, value: unknown) {
    this.filters.push({ column, op: "lt", value });
    return this;
  }

  gt(column: string, value: unknown) {
    this.filters.push({ column, op: "gt", value });
    return this;
  }

  maybeSingle() {
    this.single = true;
    return this;
  }

  then(resolve: (value: any) => any, reject?: (error: unknown) => any) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }

  private matches(row: Row): boolean {
    return this.filters.every(({ column, op, value }) => {
      const actual = (row as any)[column];
      if (op === "eq") return actual === value;
      if (op === "lt") return actual < value;
      return actual > value;
    });
  }

  private execute() {
    if (this.operation === "upsert") {
      return this.store.upsert(this.payload as Row);
    }
    const matching = [...this.store.rows.values()].filter((row) => this.matches(row));
    if (this.operation === "delete") {
      for (const row of matching) this.store.rows.delete(key(row.lesson_id, row.user_id));
      return { error: null };
    }
    if (this.store.readError) return { data: this.single ? null : [], error: this.store.readError };
    if (this.operation === "update") {
      if (this.store.updateError) return { data: null, error: this.store.updateError };
      for (const row of matching) {
        Object.assign(row, this.payload, { updated_at: new Date().toISOString() });
      }
      return { data: this.single ? (matching[0] ?? null) : matching, error: null };
    }
    return { data: this.single ? (matching[0] ?? null) : matching, error: null };
  }
}

const outline: LessonOutline = {
  sections: [{ title: "Intro", goal: "g" }],
  objectives: [],
  keyTakeaways: [],
  glossary: [],
  tools: [],
  knowledgeCheck: [],
};

function deps(store: FakeDraftStore) {
  return {
    admin: store,
    lessonId: LESSON,
    userId: USER,
    writeOutline: async () => outline,
    outlineContext: async () => ({ titles: [], takeaways: [] }),
    now: Date.now(),
  };
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

// Keep server logs out of the test output and verify they contain only type/code.
const logged: unknown[][] = [];
const realConsoleError = console.error;
console.error = (...args: unknown[]) => {
  logged.push(args);
};

console.log("=== Failed claim insert is an error, never waiting ===");
{
  const store = new FakeDraftStore();
  store.upsertError = { name: "PostgrestError", code: "42501" };
  const error = await captureError(() => startLessonWithDrafts(deps(store)));
  check("failed upsert throws", error instanceof LessonStartError);
  check(
    "failed upsert message",
    error instanceof Error && error.message === "Couldn't start the lesson. Try again",
  );
  check("failed upsert is not a waiting result", !(error as any)?.kind);
}

console.log("\n=== Empty drafts table never waits ===");
{
  const store = new FakeDraftStore();
  const result: LessonStart = await startLessonWithDrafts(deps(store));
  check("empty table claims the draft", result.kind === "resume", `kind=${result.kind}`);
  check("claim actually attempted", store.claimAttempts === 1);
  check("no waiting result", result.kind !== "waiting");
}

console.log("\n=== Failed insert that yields no row is an error ===");
{
  const store = new FakeDraftStore();
  store.dropAfterUpsert = true;
  const error = await captureError(() => startLessonWithDrafts(deps(store)));
  check("missing row after insert throws", error instanceof LessonStartError);
  check("missing row is not waiting", !(error as any)?.kind);
}

console.log("\n=== Fresh draft from a different user waits ===");
{
  const store = new FakeDraftStore();
  store.seed({
    user_id: OTHER,
    status: "building",
    updated_at: new Date(Date.now()).toISOString(),
  });
  const result: LessonStart = await startLessonWithDrafts(deps(store));
  check("fresh other-user draft → waiting", result.kind === "waiting", `kind=${result.kind}`);
  check("waiting does not claim", store.claimAttempts === 0);
}

console.log("\n=== Existing generated outline resumes without a new claim ===");
{
  const store = new FakeDraftStore();
  store.seed({
    outline,
    sections: [],
    status: "building",
    updated_at: new Date().toISOString(),
  });
  let outlineCalls = 0;
  const result = await startLessonWithDrafts({
    ...deps(store),
    writeOutline: async () => {
      outlineCalls++;
      return outline;
    },
  });
  check("stored lesson draft resumes", result.kind === "resume", `kind=${result.kind}`);
  check("existing draft does not claim again", store.claimAttempts === 0);
  check("existing draft does not regenerate outline", outlineCalls === 0);
}

console.log("\n=== Stale draft from a different user never waits ===");
{
  const store = new FakeDraftStore();
  store.seed({
    user_id: OTHER,
    status: "building",
    updated_at: new Date(Date.now() - 91_000).toISOString(),
  });
  const result: LessonStart = await startLessonWithDrafts(deps(store));
  check("stale other-user draft does not wait", result.kind === "resume", `kind=${result.kind}`);
}

console.log("\n=== Invalid claim key is an error ===");
{
  const store = new FakeDraftStore();
  const error = await captureError(() => claimDraft(store, LESSON, USER, ""));
  check("empty token throws", error instanceof LessonStartError);
  check("no claim attempted with invalid key", store.claimAttempts === 0);
}

console.log("\n=== Server logs contain only error type and code ===");
{
  check("at least one error was logged", logged.length > 0);
  const safe = logged.every(
    (args) =>
      args.length === 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "object" &&
      args[1] !== null &&
      Object.keys(args[1] as object)
        .sort()
        .join(",") === "code,type",
  );
  check("logged fields are exactly type and code", safe);
  const values = logged.map((args) => `${String(args[0])} ${JSON.stringify(args[1])}`);
  check(
    "no lesson id or user id in logs",
    values.every((v) => !v.includes(LESSON) && !v.includes(USER) && !v.includes(OTHER)),
  );
  check(
    "no claim token in logs",
    values.every((v) => !v.includes(`${USER}:`)),
  );
}

console.error = realConsoleError;
console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);

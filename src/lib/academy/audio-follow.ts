export interface FollowAlongStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const FOLLOW_ALONG_STORAGE_PREFIX = "phishguard:academy:audio:follow-along";
export const FOLLOW_ALONG_COOLDOWN_MS = 5_000;

export function followAlongStorageKey(userId: string | null): string {
  return `${FOLLOW_ALONG_STORAGE_PREFIX}:${userId ?? "anonymous"}`;
}

export function readFollowAlongPreference(
  userId: string | null,
  getStorage: () => FollowAlongStorage,
): boolean {
  try {
    const stored = getStorage().getItem(followAlongStorageKey(userId));
    return stored === null || stored === "true";
  } catch {
    return true;
  }
}

export function writeFollowAlongPreference(
  userId: string | null,
  enabled: boolean,
  getStorage: () => FollowAlongStorage,
): void {
  try {
    getStorage().setItem(followAlongStorageKey(userId), String(enabled));
  } catch {
    // Audio playback remains available when storage is disabled.
  }
}

export function followSentenceIfNeeded(
  controller: AudioFollowController,
  sentence: number,
  now: number,
  isOutOfView: () => boolean,
  scroll: () => void,
): boolean {
  if (!controller.canAutoFollow(sentence, now) || !isOutOfView()) return false;
  scroll();
  controller.markAutoFollowed(sentence);
  return true;
}

export function jumpToSentence(
  controller: AudioFollowController,
  sentence: number,
  scroll: () => void,
): boolean {
  if (!controller.beginJump(sentence)) return false;
  scroll();
  return true;
}

export class AudioFollowController {
  private enabledValue = true;
  private interactingValue = false;
  private lastManualScrollAt = Number.NEGATIVE_INFINITY;
  private readonly followedSentences = new Set<number>();

  get enabled(): boolean {
    return this.enabledValue;
  }

  get interacting(): boolean {
    return this.interactingValue;
  }

  setEnabled(enabled: boolean): void {
    this.enabledValue = enabled;
  }

  setInteracting(interacting: boolean): void {
    this.interactingValue = interacting;
  }

  noteManualScroll(now: number): void {
    this.lastManualScrollAt = now;
    this.enabledValue = false;
  }

  cooldownRemaining(now: number): number {
    return Math.max(0, FOLLOW_ALONG_COOLDOWN_MS - (now - this.lastManualScrollAt));
  }

  canAutoFollow(sentence: number, now: number): boolean {
    return (
      this.enabledValue &&
      !this.interactingValue &&
      this.cooldownRemaining(now) === 0 &&
      !this.followedSentences.has(sentence)
    );
  }

  markAutoFollowed(sentence: number): void {
    this.followedSentences.add(sentence);
  }

  resetSentences(): void {
    this.followedSentences.clear();
  }

  beginJump(sentence: number): boolean {
    if (this.interactingValue) return false;
    this.enabledValue = true;
    this.followedSentences.add(sentence);
    return true;
  }
}

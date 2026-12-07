import { useCallback, useEffect, useState } from "react";

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform?: string;
  }>;
};

export type PwaInstallResult = "accepted" | "dismissed" | "ios" | "unavailable" | "installed";

declare global {
  interface Window {
    /** Saved by the early inline listener, even when it fired before React hydration. */
    __deferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

function getIsStandalone(): boolean {
  if (typeof window === "undefined") return false;

  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true || nav.standalone === true
  );
}

function getIsIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;

  const ua = navigator.userAgent;
  const isIosDevice =
    /iPad|iPhone|iPod/.test(ua) ||
    (/Macintosh/.test(ua) &&
      typeof navigator.maxTouchPoints === "number" &&
      navigator.maxTouchPoints > 1);
  const isSafari =
    /Safari/.test(ua) && !/(Chrome|Chromium|CriOS|FxiOS|EdgiOS|OPiOS|OPT|Android)/i.test(ua);

  return isIosDevice && isSafari;
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [appInstalled, setAppInstalled] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);

  useEffect(() => {
    const syncStandalone = () => setIsStandalone(getIsStandalone());
    const onBeforeInstallPrompt = (event: Event) => {
      // Keep Chrome/Edge's native prompt for our in-app Install button.
      event.preventDefault();
      const installPrompt = event as BeforeInstallPromptEvent;
      window.__deferredInstallPrompt = installPrompt;
      setDeferredPrompt(installPrompt);
    };
    const onAppInstalled = () => {
      window.__deferredInstallPrompt = null;
      setAppInstalled(true);
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    syncStandalone();
    setIsIosSafari(getIsIosSafari());

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    // The early inline listener may have saved an event before React hydrated.
    if (window.__deferredInstallPrompt) {
      setDeferredPrompt(window.__deferredInstallPrompt);
    }

    const displayMode = window.matchMedia?.("(display-mode: standalone)");
    if (displayMode?.addEventListener) {
      displayMode.addEventListener("change", syncStandalone);
    } else if (displayMode?.addListener) {
      displayMode.addListener(syncStandalone);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      if (displayMode?.removeEventListener) {
        displayMode.removeEventListener("change", syncStandalone);
      } else if (displayMode?.removeListener) {
        displayMode.removeListener(syncStandalone);
      }
    };
  }, []);

  const isInstalled = isStandalone || appInstalled;
  const canPrompt = deferredPrompt !== null;
  const canInstall = !isInstalled;

  const promptInstall = useCallback(async (): Promise<PwaInstallResult> => {
    if (getIsStandalone() || appInstalled) return "installed";

    let savedPrompt = deferredPrompt;
    if (typeof window !== "undefined" && "__deferredInstallPrompt" in window) {
      savedPrompt = window.__deferredInstallPrompt ?? null;
    }

    if (!savedPrompt) return getIsIosSafari() ? "ios" : "unavailable";

    setDeferredPrompt(null);
    if (typeof window !== "undefined") window.__deferredInstallPrompt = null;

    try {
      await savedPrompt.prompt();
      const choice = await savedPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setAppInstalled(true);
      }
      return choice.outcome;
    } catch {
      // The browser can expire or reject a saved prompt; leave installation recoverable.
      return "unavailable";
    }
  }, [appInstalled, deferredPrompt]);

  return {
    canInstall,
    canPrompt,
    deferredPrompt,
    isInstalled,
    isIosSafari,
    isStandalone,
    promptInstall,
  };
}

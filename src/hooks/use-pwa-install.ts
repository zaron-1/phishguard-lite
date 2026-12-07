import { useCallback, useEffect, useState } from "react";

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform?: string;
  }>;
};

export type PwaInstallResult = "accepted" | "dismissed" | "ios" | "unavailable" | "installed";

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
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setAppInstalled(true);
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    syncStandalone();
    setIsIosSafari(getIsIosSafari());

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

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

    if (!deferredPrompt) return getIsIosSafari() ? "ios" : "unavailable";

    const promptEvent = deferredPrompt;
    setDeferredPrompt(null);

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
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

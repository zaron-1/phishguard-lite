import { useState } from "react";
import { Check, Download, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePwaInstall, type PwaInstallResult } from "@/hooks/use-pwa-install";

type InstallHelpMode = "ios" | "fallback";

type FallbackInstructions = {
  title: string;
  description: string;
  steps: string[];
  note?: string;
};

function isInAppBrowser(userAgent: string): boolean {
  return /(WhatsApp|Telegram|Instagram|FBAN|FBAV|FB_IAB|FBIOS|Line\/|Twitter|TikTok|Snapchat)/i.test(
    userAgent,
  );
}

function getFallbackInstructions(): FallbackInstructions {
  if (typeof navigator === "undefined") {
    return {
      title: "Install PhishGuard",
      description: "Use your browser’s installation menu to add PhishGuard.",
      steps: ["Open browser menu (⋮) → Add to Home Screen / Install PhishGuard"],
    };
  }

  const userAgent = navigator.userAgent;
  const isAndroid = /Android/i.test(userAgent);
  const isIosDevice = /iPad|iPhone|iPod/i.test(userAgent);
  const isEdge = /EdgA|EdgiOS|Edg\/|Edge/i.test(userAgent);
  const isFirefox = /Firefox|FxiOS/i.test(userAgent);
  const isChromium = /Chrome|Chromium|CriOS|OPR|SamsungBrowser/i.test(userAgent);
  const isSafari =
    /Safari/i.test(userAgent) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/i.test(userAgent);

  if (isInAppBrowser(userAgent)) {
    return {
      title: "Open PhishGuard in your browser",
      description: "This in-app browser cannot add PhishGuard to your home screen or desktop.",
      steps: [
        "Tap the menu (⋮ or …) in the top or bottom corner.",
        `Choose “Open in browser” / “Open in ${isIosDevice ? "Safari" : "Chrome"}.”`,
        "Open browser menu (⋮) → Add to Home Screen / Install PhishGuard.",
      ],
      note: "On iPhone or iPad, choose Safari, then Tap Share → Add to Home Screen.",
    };
  }

  if (isIosDevice) {
    return {
      title: "Open PhishGuard in Safari",
      description: "This iPhone or iPad browser does not support direct PWA installation.",
      steps: ["Open this page in Safari.", "Tap Share → Add to Home Screen.", "Tap Add."],
    };
  }

  if (isFirefox) {
    return {
      title: "Install PhishGuard in Firefox",
      description: isAndroid
        ? "Add PhishGuard from Firefox’s Android menu."
        : "Firefox’s installation options depend on your version and platform.",
      steps: isAndroid
        ? ["Open browser menu (⋮) → Add to Home Screen / Install PhishGuard.", "Confirm Install."]
        : [
            "Open Firefox’s menu (☰) and look for Add to Home Screen / Install PhishGuard.",
            "If Firefox does not offer installation, open PhishGuard in Chrome, Edge, or Safari.",
          ],
    };
  }

  if (isEdge) {
    return {
      title: "Install PhishGuard in Edge",
      description: "Use Edge’s application menu to install PhishGuard.",
      steps: isAndroid
        ? ["Open browser menu (⋮) → Add to Home Screen / Install PhishGuard.", "Confirm Install."]
        : ["Open browser menu (…) → Apps → Install PhishGuard.", "Confirm Install."],
    };
  }

  if (isChromium || isAndroid) {
    return {
      title: "Install PhishGuard",
      description: "Add PhishGuard to your home screen or desktop from your browser menu.",
      steps: [
        "Open browser menu (⋮).",
        "Choose Add to Home Screen / Install PhishGuard.",
        "Confirm Install.",
      ],
      note: "Open browser menu (⋮) → Add to Home Screen / Install PhishGuard",
    };
  }

  if (isSafari) {
    return {
      title: "Add PhishGuard in Safari",
      description: "Install PhishGuard as a standalone app if your Safari version supports it.",
      steps: [
        "Choose File → Add to Dock, or Share → Add to Dock.",
        "Confirm the app name and choose Add.",
        "If Add to Dock is unavailable, open PhishGuard in Chrome or Edge.",
      ],
    };
  }

  return {
    title: "Install PhishGuard",
    description: "Use your browser’s installation or home-screen menu.",
    steps: [
      "Open browser menu (⋮).",
      "Choose Add to Home Screen / Install PhishGuard.",
      "Confirm Install.",
    ],
    note: "Open browser menu (⋮) → Add to Home Screen / Install PhishGuard",
  };
}

function NumberedSteps({ steps }: { steps: string[] }) {
  return (
    <ol className="grid gap-3 pt-1">
      {steps.map((step, index) => (
        <li
          key={`${index}-${step}`}
          className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-muted/40 p-3"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
            {index + 1}
          </span>
          <p className="min-w-0 flex-1 break-words text-sm text-muted-foreground">{step}</p>
        </li>
      ))}
    </ol>
  );
}

function IosInstallHelp() {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words pr-8 text-xl">
          Add PhishGuard to your Home Screen
        </DialogTitle>
        <DialogDescription className="break-words">
          Tap Share → Add to Home Screen. It takes two quick steps in Safari.
        </DialogDescription>
      </DialogHeader>

      <ol className="grid gap-3 pt-1">
        <li className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-muted/40 p-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
            1
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold">Tap Share</p>
            <p className="mt-1 break-words text-sm text-muted-foreground">
              Find Safari’s Share button in the toolbar, then choose it.
            </p>
          </div>
          <Share className="mt-1 h-5 w-5 shrink-0 text-primary" />
        </li>
        <li className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-muted/40 p-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
            2
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold">Add to Home Screen</p>
            <p className="mt-1 break-words text-sm text-muted-foreground">
              Scroll down, tap “Add to Home Screen,” then tap “Add.”
            </p>
          </div>
        </li>
      </ol>
    </>
  );
}

function FallbackInstallHelp() {
  const instructions = getFallbackInstructions();

  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words pr-8 text-xl">{instructions.title}</DialogTitle>
        <DialogDescription className="break-words">{instructions.description}</DialogDescription>
      </DialogHeader>
      <NumberedSteps steps={instructions.steps} />
      {instructions.note && (
        <p className="break-words rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
          {instructions.note}
        </p>
      )}
    </>
  );
}

export function InstallButton({
  className,
  size,
  variant,
  label = "Install app",
}: {
  className?: string;
  size?: "sm" | "lg" | "default" | "icon";
  variant?: "default" | "outline" | "secondary" | "ghost";
  label?: string;
}) {
  const { isInstalled, isIosSafari, promptInstall } = usePwaInstall();
  const [helpMode, setHelpMode] = useState<InstallHelpMode | null>(null);

  async function handleInstall() {
    if (isInstalled) return;

    if (isIosSafari) {
      setHelpMode("ios");
      return;
    }

    let result: PwaInstallResult;
    try {
      result = await promptInstall();
    } catch {
      result = "unavailable";
    }

    if (result === "ios") {
      setHelpMode("ios");
    } else if (result === "unavailable") {
      setHelpMode("fallback");
    }
  }

  if (isInstalled) {
    return (
      <Button
        type="button"
        disabled
        size={size}
        variant={variant}
        className={`max-w-full min-w-0 ${className ?? ""}`}
        aria-label="App Installed"
      >
        <Check className="h-4 w-4 shrink-0" />
        {size !== "icon" && <span className="min-w-0 break-words">App Installed</span>}
      </Button>
    );
  }

  return (
    <>
      <Button
        type="button"
        onClick={handleInstall}
        size={size}
        variant={variant}
        className={`max-w-full min-w-0 ${className ?? ""}`}
        aria-label={label}
      >
        <Download className="h-4 w-4 shrink-0" />
        {size !== "icon" && <span className="min-w-0 break-words">{label}</span>}
      </Button>

      <Dialog
        open={helpMode !== null}
        onOpenChange={(open) => {
          if (!open) setHelpMode(null);
        }}
      >
        <DialogContent className="z-[100] w-[calc(100vw-2rem)] max-w-md rounded-2xl p-5 sm:p-6">
          {helpMode === "ios" ? <IosInstallHelp /> : <FallbackInstallHelp />}
          <DialogClose asChild>
            <Button type="button" className="w-full">
              Got it
            </Button>
          </DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}

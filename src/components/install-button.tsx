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
import { usePwaInstall } from "@/hooks/use-pwa-install";
import { toast } from "sonner";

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
  const [iosHelpOpen, setIosHelpOpen] = useState(false);

  async function handleInstall() {
    if (isInstalled) return;

    if (isIosSafari) {
      setIosHelpOpen(true);
      return;
    }

    const result = await promptInstall();

    if (result === "ios") {
      setIosHelpOpen(true);
    } else if (result === "unavailable") {
      toast.info(
        "Installation isn’t available yet. Try again in a moment, or use your browser menu and choose “Install app” / “Add to Home Screen.”",
      );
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

      <Dialog open={iosHelpOpen} onOpenChange={setIosHelpOpen}>
        <DialogContent className="z-[100] w-[calc(100vw-2rem)] max-w-md rounded-2xl p-5 sm:p-6">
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

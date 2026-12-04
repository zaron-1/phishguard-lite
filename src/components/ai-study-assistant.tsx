import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { TutorChat, type TutorLessonContext } from "@/components/tutor-chat";

const QUICK_ACTIONS = [
  "Summarize lesson",
  "Explain simply",
  "Real-world examples",
  "Quick practice check",
];

type AiStudyAssistantProps = {
  lessonId: string;
  lessonTitle: string;
  lessonContent: string;
  courseTitle?: string | null;
  objectives?: string[];
  keyTakeaways?: string[];
};

export function AiStudyAssistant({
  lessonId,
  lessonTitle,
  lessonContent,
  courseTitle,
  objectives = [],
  keyTakeaways = [],
}: AiStudyAssistantProps) {
  const [open, setOpen] = useState(false);
  const lessonContext: TutorLessonContext = {
    lessonId,
    title: lessonTitle,
    text: lessonContent,
    courseTitle,
    objectives,
    keyTakeaways,
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Sparkles className="mr-1.5 h-4 w-4" /> AI Study Assistant
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="flex w-full flex-col overflow-y-auto sm:max-w-lg">
        <SheetHeader className="text-left">
          <SheetTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" /> AI Study Assistant
          </SheetTitle>
          <SheetDescription>
            {lessonTitle}
            {courseTitle ? ` · ${courseTitle}` : ""}. The active lesson title and text are included as context.
          </SheetDescription>
        </SheetHeader>
        <TutorChat
          key={lessonId}
          threadId={null}
          lessonId={lessonId}
          lessonContext={lessonContext}
          quickActions={QUICK_ACTIONS}
          placeholder="Ask about this lesson…"
          compact
        />
      </SheetContent>
    </Sheet>
  );
}

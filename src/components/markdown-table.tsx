import type { ComponentPropsWithoutRef } from "react";

/** Lightweight GFM-style table renderer (no extra dependency). */
export function MarkdownTable(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="my-4 w-full overflow-x-auto">
      <table {...props} className="w-full border-collapse border border-border text-sm" />
    </div>
  );
}

export function MarkdownTh(props: ComponentPropsWithoutRef<"th">) {
  return <th {...props} className="border border-border bg-muted px-3 py-2 text-left font-semibold" />;
}

export function MarkdownTd(props: ComponentPropsWithoutRef<"td">) {
  return <td {...props} className="border border-border px-3 py-2 align-top" />;
}

export function MarkdownTr(props: ComponentPropsWithoutRef<"tr">) {
  return <tr {...props} className="even:bg-muted/30" />;
}

export const markdownComponents = {
  table: MarkdownTable,
  th: MarkdownTh,
  td: MarkdownTd,
  tr: MarkdownTr,
};

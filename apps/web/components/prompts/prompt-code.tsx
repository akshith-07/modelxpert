"use client";

import { Fragment, ReactNode } from "react";
import { cn } from "@/components/ui";

// Same rule as detectVariables in ./types: {{name}} or {{dotted.path}}.
const VAR_SPLIT = /({{\s*[a-zA-Z0-9_.]+\s*}})/g;
const IS_VAR = /^{{\s*[a-zA-Z0-9_.]+\s*}}$/;

/** Text with every {{variable}} highlighted in the accent colour. */
export function HighlightVars({ text }: { text: string }) {
  const parts = text.split(VAR_SPLIT);
  return (
    <>
      {parts.map((part, i) => IS_VAR.test(part)
        ? <span key={i} className="rounded-[4px] bg-accent-soft px-[3px] text-accent">{part}</span>
        : <Fragment key={i}>{part}</Fragment>)}
    </>
  );
}

export type CodeLine = { text: string; n?: number | null; tone?: "add" | "del" | "same" };

const lineTone = {
  same: "",
  add: "bg-good-soft text-text",
  del: "bg-bad-soft line-through decoration-bad/60",
};

/** One line of the prototype's code view: muted line number gutter, wrapped text, optional add/del tint. */
export function CodeLineRow({ line, marker }: { line: CodeLine; marker?: ReactNode }) {
  return (
    <div className={cn("relative min-h-[1.7em] whitespace-pre-wrap break-words pr-3 pl-[46px]", lineTone[line.tone ?? "same"])}>
      <span aria-hidden="true" className="absolute left-0 w-[30px] select-none text-right text-muted opacity-55">{line.n ?? ""}</span>
      {marker}
      {line.text ? <HighlightVars text={line.text} /> : " "}
    </div>
  );
}

/** Read-only prompt view with line numbers and highlighted {{variables}} (prototype "code" block). */
export function PromptCode({ text, empty = "(empty)", className, label }: { text: string; empty?: string; className?: string; label?: string }) {
  if (!text) {
    return <div className={cn("mono rounded-[12px] border bg-bg-elev px-4 py-3.5 text-[12.8px] text-muted", className)}>{empty}</div>;
  }
  const lines = text.split("\n");
  return (
    <div role="region" aria-label={label} className={cn("mono max-h-[440px] overflow-auto rounded-[12px] border bg-bg-elev py-3.5 text-[12.8px] leading-[1.7] text-text-2", className)}>
      {lines.map((l, i) => <CodeLineRow key={i} line={{ text: l, n: i + 1 }} />)}
    </div>
  );
}

"use client";

import { useMemo } from "react";
import { cn } from "@/components/ui";

export type DiffPart = { kind: "same" | "add" | "del"; text: string };

/** Splits into words and whitespace runs so the diff keeps the original layout. */
const tokenize = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];

const MAX_TOKENS = 2000;

/** Word-level diff (longest common subsequence). Falls back to a whole-text replace for very long outputs. */
export function diffWords(a: string, b: string): { parts: DiffPart[]; truncated: boolean } {
  const x = tokenize(a), y = tokenize(b);
  if (x.length > MAX_TOKENS || y.length > MAX_TOKENS) {
    return { parts: a === b ? [{ kind: "same", text: a }] : [{ kind: "del", text: a }, { kind: "add", text: b }], truncated: true };
  }
  const n = x.length, m = y.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart["kind"], text: string) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push("same", x[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push("del", x[i]); i++; }
    else { push("add", y[j]); j++; }
  }
  while (i < n) push("del", x[i++]);
  while (j < m) push("add", y[j++]);
  return { parts, truncated: false };
}

export function DiffView({ a, b }: { a: string; b: string }) {
  const { parts, truncated } = useMemo(() => diffWords(a, b), [a, b]);
  const changed = parts.filter((p) => p.kind !== "same" && p.text.trim()).length;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted">
        {a === b ? <span className="font-medium text-good">Outputs are identical.</span> : <span>{changed} changed segment{changed === 1 ? "" : "s"}</span>}
        <span className="inline-flex items-center gap-1"><span className="rounded bg-bad-soft px-1 text-bad line-through">removed</span> only in A</span>
        <span className="inline-flex items-center gap-1"><span className="rounded bg-good-soft px-1 text-good">added</span> only in B</span>
        {truncated && <span className="text-warn">Outputs are too long for a word diff; showing both in full.</span>}
      </div>
      <pre className="mono max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-[12px] border bg-bg-elev p-3.5 text-[12.5px] leading-relaxed text-text-2">
        {parts.map((p, k) => (
          <span key={k} className={cn(p.kind === "add" && "rounded-sm bg-good-soft text-good", p.kind === "del" && "rounded-sm bg-bad-soft text-bad line-through")}>
            {p.text}
          </span>
        ))}
      </pre>
    </div>
  );
}

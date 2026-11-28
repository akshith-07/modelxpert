"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button, SectionLabel, Textarea, Tile } from "@/components/ui";
import { PromptCode } from "./prompt-code";
import { asText, FewShot } from "./types";

/** Edits [{input, output}] few-shot examples. Values that are not strings (e.g. JSON objects) are kept as-is until edited. */
export function FewShotEditor({ value, onChange, readOnly }: { value: FewShot[]; onChange: (v: FewShot[]) => void; readOnly?: boolean }) {
  const update = (i: number, key: "input" | "output", text: string) =>
    onChange(value.map((ex, j) => (j === i ? { ...ex, [key]: text } : ex)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= value.length) return;
    const next = [...value];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  if (!value.length && readOnly) return <p className="text-sm text-muted">No few-shot examples in this version.</p>;

  return (
    <div className="space-y-3">
      {!value.length && (
        <p className="text-sm text-muted">
          No examples yet. Few-shot examples are sent before the real input as user / assistant turns, in this order.
        </p>
      )}
      {value.map((ex, i) => {
        const missing = [ex.input, ex.output].map((x) => x === undefined || x === null || x === "");
        return (
          <Tile key={i}>
            <div className="mb-2 flex min-h-[30px] items-center justify-between">
              <SectionLabel className="mb-0">Example {i + 1}</SectionLabel>
              {!readOnly && (
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></Button>
                  <Button size="sm" variant="ghost" title="Move down" disabled={i === value.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></Button>
                  <Button size="sm" variant="ghost" title="Remove example" onClick={() => onChange(value.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              )}
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              <div>
                <div className="mb-1 text-[11.5px] font-medium text-text-2">User input</div>
                {readOnly ? <PromptCode text={asText(ex.input)} label={`Example ${i + 1} user input`} className="max-h-60" /> : (
                  <Textarea value={asText(ex.input)} onChange={(e) => update(i, "input", e.target.value)}
                    className="min-h-20 bg-bg-elev" placeholder="Example input" aria-label={`Example ${i + 1} user input`} />
                )}
                {missing[0] && <p className="mt-1 text-xs text-warn">Input is empty.</p>}
              </div>
              <div>
                <div className="mb-1 text-[11.5px] font-medium text-text-2">Expected assistant output</div>
                {readOnly ? <PromptCode text={asText(ex.output)} label={`Example ${i + 1} expected output`} className="max-h-60" /> : (
                  <Textarea value={asText(ex.output)} onChange={(e) => update(i, "output", e.target.value)}
                    className="min-h-20 bg-bg-elev" placeholder="Example output" aria-label={`Example ${i + 1} expected output`} />
                )}
                {missing[1] && <p className="mt-1 text-xs text-warn">Output is empty.</p>}
              </div>
            </div>
          </Tile>
        );
      })}
      {!readOnly && (
        <Button size="sm" variant="secondary" onClick={() => onChange([...value, { input: "", output: "" }])}>
          <Plus className="h-3.5 w-3.5" /> Add example
        </Button>
      )}
    </div>
  );
}

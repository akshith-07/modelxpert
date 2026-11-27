"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Empty, ErrorBox, Field, Select, Spinner, cn } from "@/components/ui";
import { api } from "@/lib/api";
import { DiffField, DiffResult, DiffRow, PromptTemplate, PromptVersion } from "./types";

const FIELD_LABELS: Record<keyof DiffResult["fields"], string> = {
  system_prompt: "System prompt",
  user_template: "User template",
  few_shot: "Few-shot examples",
};

const CONTEXT = 3;

/** Groups long runs of unchanged lines so the changes stay visible. */
function collapse(rows: DiffRow[], show: boolean): (DiffRow | { hidden: number; key: string })[] {
  if (show) return rows;
  const out: (DiffRow | { hidden: number; key: string })[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") { out.push(rows[i]); i++; continue; }
    let j = i;
    while (j < rows.length && rows[j].kind === "same") j++;
    const run = j - i;
    const head = i === 0 ? 0 : CONTEXT, tail = j === rows.length ? 0 : CONTEXT;
    if (run > head + tail + 1) {
      out.push(...rows.slice(i, i + head));
      out.push({ hidden: run - head - tail, key: `h${i}` });
      out.push(...rows.slice(j - tail, j));
    } else out.push(...rows.slice(i, j));
    i = j;
  }
  return out;
}

const cellTone = { same: "", changed: "bg-warn-soft/60", added: "bg-good-soft/70", removed: "bg-bad-soft/70" } as const;

function SideBySide({ field, showAll }: { field: DiffField; showAll: boolean }) {
  if (!field.rows.length) return <p className="text-sm text-muted">Empty in both versions.</p>;
  const items = collapse(field.rows, showAll);
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="mono w-full table-fixed text-xs">
        <colgroup><col className="w-10" /><col /><col className="w-10" /><col /></colgroup>
        <tbody>
          {items.map((it, idx) => "hidden" in it ? (
            <tr key={it.key} className="bg-panel-2 text-muted">
              <td colSpan={4} className="px-3 py-1 text-center text-[11px]">{it.hidden} unchanged line{it.hidden === 1 ? "" : "s"}</td>
            </tr>
          ) : (
            <tr key={idx} className="align-top">
              <td className="select-none border-r px-2 py-0.5 text-right text-muted">{it.left?.n ?? ""}</td>
              <td className={cn("whitespace-pre-wrap break-words border-r px-2 py-0.5",
                it.left ? (it.kind === "added" ? "" : cellTone[it.kind]) : "bg-panel-2/60")}>
                {it.left && (it.kind === "removed" || it.kind === "changed") && <span className="mr-1 select-none text-bad">−</span>}
                {it.left?.text ?? ""}
              </td>
              <td className="select-none border-r px-2 py-0.5 text-right text-muted">{it.right?.n ?? ""}</td>
              <td className={cn("whitespace-pre-wrap break-words px-2 py-0.5",
                it.right ? (it.kind === "removed" ? "" : it.kind === "changed" ? "bg-good-soft/60" : cellTone[it.kind]) : "bg-panel-2/60")}>
                {it.right && (it.kind === "added" || it.kind === "changed") && <span className="mr-1 select-none text-good">+</span>}
                {it.right?.text ?? ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function VersionDiff({ templates, current }: { templates: PromptTemplate[]; current: PromptVersion }) {
  const all = useMemo(() => templates.flatMap((t) => t.versions.map((v) => ({ t, v }))), [templates]);
  const options = all.map(({ t, v }) => ({ value: v.id, label: `${t.name} v${v.version} · ${v.status}` }));
  const own = templates.find((t) => t.id === current.template_id);
  const defaultLeft = () => {
    const prev = own?.versions.filter((v) => v.version < current.version).at(-1);
    return prev?.id ?? own?.versions.find((v) => v.id !== current.id)?.id ?? current.id;
  };
  const [a, setA] = useState(defaultLeft);
  const [b, setB] = useState(current.id);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { setB(current.id); setA(defaultLeft()); }, [current.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = useQuery({
    queryKey: ["prompt-diff", a, b], enabled: !!a && !!b && a !== b,
    queryFn: () => api<DiffResult>(`/prompt-versions/diff?a=${a}&b=${b}`),
  });
  const d = q.data;

  return (
    <div className="space-y-4">
      <Card>
        <div className="grid items-end gap-3 md:grid-cols-[1fr_auto_1fr]">
          <Field label="Left (before)"><Select value={a} onChange={setA} options={options} /></Field>
          <Button variant="ghost" title="Swap sides" onClick={() => { setA(b); setB(a); }} className="mb-0.5">
            <ArrowLeftRight className="h-4 w-4" />
          </Button>
          <Field label="Right (after)"><Select value={b} onChange={setB} options={options} /></Field>
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show unchanged lines
        </label>
      </Card>

      {a === b ? (
        <Empty title="Pick two different versions">Choose another version on the left or the right to compare line by line.</Empty>
      ) : q.isLoading ? <Spinner /> : q.error ? <ErrorBox error={q.error} /> : d ? (
        <>
          {d.identical && <div className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info">The prompt content is identical in both versions.</div>}
          <div className="flex flex-wrap gap-2 text-xs">
            {d.variables.added.map((v) => <Badge key={`va${v}`} tone="good">+ {`{{${v}}}`}</Badge>)}
            {d.variables.removed.map((v) => <Badge key={`vr${v}`} tone="bad">− {`{{${v}}}`}</Badge>)}
            {d.tags.added.map((v) => <Badge key={`ta${v}`} tone="good">+ tag {v}</Badge>)}
            {d.tags.removed.map((v) => <Badge key={`tr${v}`} tone="bad">− tag {v}</Badge>)}
          </div>
          {(d.a.notes || d.b.notes) && (
            <div className="grid gap-3 text-xs md:grid-cols-2">
              <div className="rounded-lg bg-panel-2 p-2"><span className="text-muted">v{d.a.version} notes: </span>{d.a.notes || "—"}</div>
              <div className="rounded-lg bg-panel-2 p-2"><span className="text-muted">v{d.b.version} notes: </span>{d.b.notes || "—"}</div>
            </div>
          )}
          {(Object.keys(FIELD_LABELS) as (keyof DiffResult["fields"])[]).map((k) => {
            const f = d.fields[k];
            return (
                <Card key={k} title={FIELD_LABELS[k]}
                  subtitle={`${d.a.template_name} v${d.a.version} → ${d.b.template_name} v${d.b.version}`}
                  actions={f.identical ? <Badge>no changes</Badge> : (
                    <div className="flex gap-1">
                      {f.stats.added > 0 && <Badge tone="good">+{f.stats.added}</Badge>}
                      {f.stats.removed > 0 && <Badge tone="bad">−{f.stats.removed}</Badge>}
                      {f.stats.changed > 0 && <Badge tone="warn">~{f.stats.changed}</Badge>}
                    </div>
                  )}>
                  <SideBySide field={f} showAll={showAll} />
                </Card>
            );
          })}
        </>
      ) : null}
    </div>
  );
}

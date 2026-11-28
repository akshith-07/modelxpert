"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { EvaluatorType } from "@/components/evaluators/evaluator-form";
import { draftFrom, emptyDraft, SuiteBuilder, SuiteDraft, SuiteUsage } from "@/components/evaluators/suite-builder";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Empty, ErrorBox, IconTile, PageHeader, SectionLabel, Spinner, Tile } from "@/components/ui";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";

type Selection = { kind: "suite"; id: string } | { kind: "new"; draft: SuiteDraft; seq: number };

export default function Evaluators() {
  const { project, me } = useProject();
  const pid = project?.id;
  const canEdit = can(me?.role, "engineer");
  const suites = useQuery({ queryKey: ["suites", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/suites`) });
  const usage = useQuery({ queryKey: ["suite-usage", pid], enabled: !!pid, queryFn: () => api<Record<string, SuiteUsage>>(`/projects/${pid}/suites/usage`) });
  const types = useQuery({ queryKey: ["evaluator-types"], queryFn: () => api<EvaluatorType[]>("/evaluator-types"), staleTime: Infinity });
  const models = useQuery({ queryKey: ["models"], queryFn: () => api<any[]>("/models") });
  const configs = useQuery({ queryKey: ["configs", pid], enabled: !!pid, queryFn: () => api<any[]>(`/projects/${pid}/configs`) });
  const [sel, setSel] = useState<Selection | null>(null);
  const qc = useQueryClient();
  const onSaved = (s: any) => {
    // Show the saved suite immediately; the background refetch keeps the list authoritative.
    qc.setQueryData<any[]>(["suites", pid], (old) => (old ? (old.some((x) => x.id === s.id) ? old.map((x) => (x.id === s.id ? s : x)) : [...old, s]) : [s]));
    setSel({ kind: "suite", id: s.id });
  };

  const list = suites.data ?? [];
  const current: Selection | null = sel ?? (list[0] ? { kind: "suite", id: list[0].id } : null);
  const suite = current?.kind === "suite" ? list.find((s) => s.id === current.id) ?? null : null;
  const initial = current?.kind === "new" ? current.draft : suite ? draftFrom(suite) : emptyDraft();
  const startNew = (draft: SuiteDraft = emptyDraft()) => setSel({ kind: "new", draft, seq: Date.now() });

  if (!project) return <Spinner />;
  const loading = suites.isLoading || types.isLoading;
  const error = suites.error || types.error || usage.error;

  return (
    <div>
      <PageHeader title="Evaluators"
        description="Evaluation suites define what a successful output is. Compose evaluators from the registry, set which are required and how they are weighted, then use the suite in the playground and experiments."
        actions={canEdit && <Button onClick={() => startNew()}><Plus className="h-4 w-4" /> New suite</Button>} />
      {error ? <ErrorBox error={error} /> : loading ? <Spinner /> : (
        <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-2">
            {(list.length > 0 || current?.kind === "new") && <SectionLabel>Suites · {list.length}</SectionLabel>}
            {!list.length && current?.kind !== "new" && (
              <Empty title="No suites yet" action={canEdit ? <Button onClick={() => startNew()}>Create a suite</Button> : undefined}>
                Every experiment needs a suite to decide whether an output succeeded.
              </Empty>
            )}
            {current?.kind === "new" && (
              <Tile active className="flex items-center gap-2.5">
                <IconTile icon={Plus} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{current.draft.name || "New suite"}</span>
                <Badge tone="accent">unsaved</Badge>
              </Tile>
            )}
            {list.map((s) => {
              const u = usage.data?.[s.id];
              const active = current?.kind === "suite" && current.id === s.id;
              return (
                <Tile key={s.id} active={active} onClick={() => setSel({ kind: "suite", id: s.id })}>
                  <div className="flex items-center gap-2.5">
                    <IconTile icon={ListChecks} size="sm" tone={active ? "accent" : "neutral"} />
                    <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{s.name}</span>
                    {u?.locked && <Lock className="h-3.5 w-3.5 shrink-0 text-warn" aria-label="locked" />}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <Badge>{s.evaluators.length} evaluator{s.evaluators.length === 1 ? "" : "s"}</Badge>
                    {u?.is_default && <Badge tone="accent">default</Badge>}
                    {u && u.experiments.length > 0 && <Badge tone="info">{u.experiments.length} experiment{u.experiments.length === 1 ? "" : "s"}</Badge>}
                    {s.judge_model_id && <Badge tone="warn">judge</Badge>}
                  </div>
                  <div className="mt-1.5 text-[11px] text-muted">created {ago(s.created_at)}</div>
                </Tile>
              );
            })}
          </aside>
          <div className="min-w-0">
            {current?.kind === "suite" && (!suite || usage.isLoading) ? <Spinner label="Loading suite…" /> : current ? (
              <SuiteBuilder
                key={current.kind === "new" ? `new-${current.seq}` : current.id}
                projectId={project.id} suite={suite} initial={initial}
                usage={current.kind === "suite" ? usage.data?.[current.id] : undefined}
                types={types.data ?? []} models={models.data ?? []} configs={configs.data ?? []} canEdit={canEdit}
                onSaved={onSaved}
                onDuplicate={(draft) => startNew(draft)} />
            ) : (
              <Empty title="Select or create a suite">Suites appear on the left.</Empty>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

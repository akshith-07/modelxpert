"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Eye, EyeOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { DraftVersion, ReviewDetail } from "@/components/reviews/review-detail";
import { inputText, ReviewList, Taxonomy } from "@/components/reviews/types";
import { Badge, Button, Callout, Chips, Empty, ErrorBox, PageHeader, SectionLabel, Select, Spinner, StatusBadge, Tile } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num } from "@/lib/format";

const PAGE = 25;
type Dataset = { id: string; name: string; versions: { id: string; version: number; status: string; sample_count: number }[] };

export default function ReviewsPage() {
  const { project, me } = useProject();
  const [status, setStatus] = useState("pending");
  const [experiment, setExperiment] = useState("");
  const [reveal, setReveal] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => { setOffset(0); setSelected(null); }, [project?.id, status, experiment, reveal]);

  const taxonomy = useQuery({ queryKey: ["review-taxonomy"], queryFn: () => api<Taxonomy>("/review-taxonomy"), staleTime: 600_000 });
  const facets = useQuery({
    queryKey: ["trace-facets", project?.id], enabled: !!project,
    queryFn: () => api<{ experiments: { value: string; name: string }[] }>(`/projects/${project!.id}/traces/facets`),
  });
  const datasets = useQuery({
    queryKey: ["datasets", project?.id], enabled: !!project,
    queryFn: () => api<Dataset[]>(`/projects/${project!.id}/datasets`),
  });
  const params = new URLSearchParams({ status, offset: String(offset), limit: String(PAGE) });
  if (experiment) params.set("experiment_id", experiment);
  if (reveal) params.set("reveal", "true");
  const list = useQuery({
    queryKey: ["reviews", project?.id, params.toString()], enabled: !!project,
    queryFn: () => api<ReviewList>(`/projects/${project!.id}/reviews?${params.toString()}`),
    placeholderData: (prev) => prev,
  });

  const drafts: DraftVersion[] = useMemo(() => (datasets.data ?? []).flatMap((d) => d.versions
    .filter((v) => v.status === "draft")
    .map((v) => ({ id: v.id, label: `${d.name} v${v.version} (${v.sample_count} samples)` }))), [datasets.data]);

  const items = list.data?.items ?? [];
  const current = items.find((i) => i.id === selected) ?? items[0];
  const counts = list.data?.counts ?? {};
  const total = list.data?.total ?? 0;
  const canReveal = !!taxonomy.data?.can_reveal;

  const next = () => {
    // After a decision on the pending tab the item leaves the list; select the following one.
    const idx = items.findIndex((i) => i.id === current?.id);
    const after = items[idx + 1] ?? items[idx - 1];
    setSelected(after?.id ?? null);
  };

  if (!project) return <div><PageHeader title="Review queue" /><Empty title="No project selected">Select a project to review its outputs.</Empty></div>;

  return (
    <div>
      <PageHeader title="Human review queue"
        description="Outputs that need a human judgement: inconclusive evaluations, required reviews and traces queued by hand. Model and configuration names are hidden by default to reduce bias."
        actions={canReveal && (
          <Button variant={reveal ? "primary" : "secondary"} onClick={() => setReveal((v) => !v)}
            title="Admins can reveal which model and configuration produced each output">
            {reveal ? <><Eye className="h-4 w-4" /> Identities revealed</> : <><EyeOff className="h-4 w-4" /> Blind review</>}
          </Button>
        )} />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Chips label="Filter by review status" value={status} onChange={setStatus} options={[
          { value: "pending", label: "Pending", count: counts.pending ?? 0 },
          { value: "approved", label: "Approved", count: counts.approved ?? 0 },
          { value: "rejected", label: "Rejected", count: counts.rejected ?? 0 },
          { value: "all", label: "All" },
        ]} />
        <Select className="w-full sm:w-64" value={experiment} onChange={setExperiment} placeholder="All experiments and sources"
          options={(facets.data?.experiments ?? []).map((e) => ({ value: e.value, label: e.name }))} />
      </div>
      {list.data && (list.data.blind ? (
        <Callout tone="accent" icon={EyeOff} className="mb-4" title="Blind review">
          Model, configuration, variant, latency, tokens and cost are hidden so each output is judged on its own merits.
          {canReveal && " As an admin you can reveal identities with the button above."}
        </Callout>
      ) : (
        <Callout tone="warn" icon={Eye} className="mb-4" title="Identities revealed">
          You can see which model and configuration produced each output. Switch back to blind review to reduce bias.
        </Callout>
      ))}
      <ErrorBox error={list.error || taxonomy.error} />

      {list.isLoading ? <Spinner label="Loading the queue…" /> : !items.length ? (
        <Empty title={status === "pending" ? "Nothing waiting for review" : `No ${status === "all" ? "" : status} reviews`}>
          {status === "pending"
            ? "Experiment traces with inconclusive evaluations land here automatically. You can also send any trace here from Request traces."
            : "Decided reviews will appear here."}
        </Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3">
            <SectionLabel className="mb-0">Queue · {num(total)}</SectionLabel>
            <div className="space-y-2">
              {items.map((r) => (
                <Tile key={r.id} onClick={() => setSelected(r.id)} active={current?.id === r.id} className="p-3">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge status={r.status} />
                    <span className="text-[11px] text-muted">{ago(r.reviewed_at ?? r.created_at)}</span>
                  </div>
                  <div className="mt-1.5 line-clamp-2 text-[12.5px]">{inputText(r.trace?.input_payload)}</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
                    <span>{r.reason}</span>
                    {r.trace && <>· eval <StatusBadge status={r.trace.status} /></>}
                    {!r.blind && r.trace?.config && <Badge tone="info">{r.trace.config.model}</Badge>}
                  </div>
                </Tile>
              ))}
            </div>
            <div className="flex items-center justify-between text-xs text-muted">
              <span>{num(offset + 1)}–{num(Math.min(offset + PAGE, total))} of {num(total)}</span>
              <div className="flex gap-1">
                <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} title="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
                <Button size="sm" variant="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)} title="Next page"><ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          </div>
          {current && (
            <ReviewDetail key={`${current.id}:${current.status}:${current.reviewed_at ?? ""}:${current.blind}`} review={current}
              taxonomy={taxonomy.data} drafts={drafts} canDecide={can(me?.role, "reviewer")}
              onDecided={() => { if (status === "pending") next(); }} />
          )}
        </div>
      )}
    </div>
  );
}

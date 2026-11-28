"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useProject } from "@/components/project-context";
import { Badge, Bar, Chips, Empty, Input, LinkButton, PageHeader, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num, pct, typeLabel } from "@/lib/format";

/** Display order for the status filter; statuses not listed here are appended as they appear. */
const STATUS_ORDER = ["running", "validating", "processing", "analysing", "paused", "draft", "completed", "cancelled", "failed"];

const statusLabel = (s: string) => {
  const t = s.replaceAll("_", " ");
  return t[0].toUpperCase() + t.slice(1);
};

export default function Experiments() {
  const { project } = useProject();
  const router = useRouter();
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const q = useQuery({
    queryKey: ["experiments", project?.id], enabled: !!project,
    queryFn: () => api<any[]>(`/projects/${project!.id}/experiments`), refetchInterval: 5000,
  });

  const all = useMemo(() => q.data ?? [], [q.data]);
  const filterOptions = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of all) counts[e.status] = (counts[e.status] ?? 0) + 1;
    const present = Object.keys(counts).sort((a, b) => {
      const ia = STATUS_ORDER.indexOf(a), ib = STATUS_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return [{ value: "all", label: "All", count: all.length }, ...present.map((s) => ({ value: s, label: statusLabel(s), count: counts[s] }))];
  }, [all]);
  // a filter whose status no longer exists falls back to "all"
  const active = filterOptions.some((o) => o.value === filter) ? filter : "all";
  const needle = search.trim().toLowerCase();
  const rows = all.filter((e) => (active === "all" || e.status === active)
    && (!needle || `${e.name} ${e.hypothesis ?? ""} ${e.variants.map((v: any) => v.key).join(" ")}`.toLowerCase().includes(needle)));

  return (
    <div>
      <PageHeader title="Experiments"
        description="Randomized A/B/n experiments: Flagsmith assigns every input to exactly one AI configuration and computes the statistics."
        actions={<LinkButton href="/experiments/new"><Plus className="h-4 w-4" /> New experiment</LinkButton>} />
      {q.isLoading ? <Spinner /> : !all.length ? (
        <Empty title="No experiments yet" action={<LinkButton href="/experiments/new">Create the first experiment</LinkButton>}>
          Compare prompts, models or complete configurations on a frozen dataset.
        </Empty>
      ) : (
        <>
          <div className="mb-3.5 flex flex-wrap items-center gap-3">
            <Chips label="Filter by status" value={active} onChange={setFilter} options={filterOptions} />
            <div className="relative w-full sm:ml-auto sm:w-[260px]">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-[15px] w-[15px] -translate-y-1/2 text-muted" />
              <Input value={search} onChange={(x) => setSearch(x.target.value)} placeholder="Search experiments…" aria-label="Search experiments" className="pl-[33px]" />
            </div>
          </div>
          <Table head={["Experiment", "Type", "Variants", "Progress", "Best chance", "Status", "Created"]}>
            {rows.length ? rows.map((e) => {
              const p = e.progress_counts;
              const done = p.total ? p.processed / p.total : null;
              return (
                <tr key={e.id} className="cursor-pointer" onClick={() => router.push(`/experiments/${e.id}`)}>
                  <Td>
                    <Link href={`/experiments/${e.id}`} onClick={(x) => x.stopPropagation()} className="font-medium hover:text-accent">{e.name}</Link>
                    <div className="mt-0.5 max-w-[460px] truncate text-xs text-muted">{e.hypothesis}</div>
                  </Td>
                  <Td><Badge tone="accent">{typeLabel[e.type] ?? e.type}</Badge></Td>
                  <Td><div className="flex flex-wrap gap-1">{e.variants.map((v: any) => (
                    <Badge key={v.id} tone={v.is_control ? "neutral" : "info"} className="mono">{v.key} · {v.allocation}%</Badge>))}</div></Td>
                  <Td className="min-w-[150px]">
                    {done !== null && <Bar value={done} tone={done >= 1 ? "good" : "accent"} />}
                    <div className={`mono text-[11.5px] whitespace-nowrap text-muted ${done !== null ? "mt-1" : ""}`}>
                      {num(p.processed)}{p.total ? ` / ${num(p.total)}` : ""} inputs
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {e.best ? (
                      <div title={`Flagsmith, as of ${e.best.as_of ? new Date(e.best.as_of).toLocaleString() : "last refresh"}`}>
                        <b className={`tabular font-semibold ${e.best.chance_to_win >= 0.95 ? "text-good" : e.best.chance_to_win <= 0.05 ? "text-bad" : ""}`}>{pct(e.best.chance_to_win)}</b>
                        <div className="mono text-[11.5px] text-muted">{e.best.variant}</div>
                      </div>
                    ) : <span className="text-muted">—</span>}
                  </Td>
                  <Td><StatusBadge status={e.status} /></Td>
                  <Td className="text-xs whitespace-nowrap text-muted">{ago(e.created_at)}</Td>
                </tr>
              );
            }) : (
              <tr><Td colSpan={7} className="py-10 text-center text-muted">No experiments match these filters.</Td></tr>
            )}
          </Table>
        </>
      )}
    </div>
  );
}

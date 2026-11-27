"use client";

import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Plus } from "lucide-react";
import Link from "next/link";
import { useProject } from "@/components/project-context";
import { Badge, Empty, LinkButton, PageHeader, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, typeLabel } from "@/lib/format";

export default function Experiments() {
  const { project } = useProject();
  const q = useQuery({
    queryKey: ["experiments", project?.id], enabled: !!project,
    queryFn: () => api<any[]>(`/projects/${project!.id}/experiments`), refetchInterval: 5000,
  });
  return (
    <div>
      <PageHeader title="Experiments"
        description="Randomized A/B/n experiments: Flagsmith assigns every input to exactly one AI configuration and computes the statistics."
        actions={<LinkButton href="/experiments/new"><Plus className="h-4 w-4" /> New experiment</LinkButton>} />
      {q.isLoading ? <Spinner /> : !q.data?.length ? (
        <Empty title="No experiments yet" action={<LinkButton href="/experiments/new">Create the first experiment</LinkButton>}>
          Compare prompts, models or complete configurations on a frozen dataset.
        </Empty>
      ) : (
        <Table head={["Experiment", "Type", "Variants", "Progress", "Status", "Created"]}>
          {q.data.map((e) => {
            const p = e.progress_counts;
            return (
              <tr key={e.id} className="hover:bg-panel-2">
                <Td>
                  <Link href={`/experiments/${e.id}`} className="font-medium hover:text-accent flex items-center gap-2">
                    <FlaskConical className="h-4 w-4 text-muted" />{e.name}
                  </Link>
                  <div className="mt-0.5 line-clamp-1 max-w-md text-xs text-muted">{e.hypothesis}</div>
                </Td>
                <Td><Badge tone="accent">{typeLabel[e.type] ?? e.type}</Badge></Td>
                <Td><div className="flex flex-wrap gap-1">{e.variants.map((v: any) => (
                  <Badge key={v.id} tone={v.is_control ? "neutral" : "info"}>{v.key} · {v.allocation}%</Badge>))}</div></Td>
                <Td className="whitespace-nowrap text-xs text-muted">{p.processed}{p.total ? ` / ${p.total}` : ""} inputs</Td>
                <Td><StatusBadge status={e.status} /></Td>
                <Td className="text-xs text-muted">{ago(e.created_at)}</Td>
              </tr>
            );
          })}
        </Table>
      )}
    </div>
  );
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus, Search, Workflow } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { ConfigDetailModal, ParamChips } from "@/components/prompts/config-detail";
import { ProjectGate } from "@/components/prompts/project-gate";
import { AIConfig, AIModel } from "@/components/prompts/types";
import { Badge, Empty, ErrorBox, Input, LinkButton, PageHeader, Select, Spinner, StatusBadge, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago } from "@/lib/format";

export default function ConfigurationsPage() {
  return <Suspense fallback={<Spinner />}><ProjectGate><Configurations /></ProjectGate></Suspense>;
}

function Configurations() {
  const { project, me } = useProject();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canEdit = can(me?.role, "engineer");
  const pid = project?.id;
  const [showArchived, setShowArchived] = useState(false);
  const [search, setSearch] = useState("");
  const [modelFilter, setModelFilter] = useState("");

  const configs = useQuery({
    queryKey: ["configs", pid, "all"], enabled: !!pid,
    queryFn: () => api<AIConfig[]>(`/projects/${pid}/configs?include_archived=true`),
  });
  const models = useQuery({ queryKey: ["models"], queryFn: () => api<AIModel[]>("/models") });
  const modelById = useMemo(() => Object.fromEntries((models.data ?? []).map((m) => [m.id, m])), [models.data]);

  const openId = params.get("config");
  const open = (configs.data ?? []).find((c) => c.id === openId);
  const setOpen = (id: string | null) => router.replace(id ? `${pathname}?config=${id}` : pathname, { scroll: false });

  const all = configs.data ?? [];
  const archivedCount = all.filter((c) => c.archived).length;
  const list = all.filter((c) =>
    (showArchived || !c.archived) &&
    (!modelFilter || c.model_id === modelFilter) &&
    (!search.trim() || `${c.name} ${c.model.display_name} ${c.prompt.template_name} ${c.id}`.toLowerCase().includes(search.trim().toLowerCase())));
  const usedModels = [...new Map(all.map((c) => [c.model_id, c.model.display_name])).entries()];

  if (!project) return <Spinner />;
  return (
    <div>
      <PageHeader title="AI Configurations"
        description="An AI configuration is an immutable bundle of model, prompt version, parameters, response format and input processing. Its id is what Flagsmith variants and deployments point at."
        actions={canEdit ? <LinkButton href="/configurations/new"><Plus className="h-4 w-4" /> New configuration</LinkButton> : undefined} />

      {configs.isLoading ? <Spinner /> : configs.error ? <ErrorBox error={configs.error} /> : !all.length ? (
        <Empty title="No configurations yet"
          action={canEdit ? <LinkButton href="/configurations/new">Create the first configuration</LinkButton> : undefined}>
          Pick a model and a published prompt version, set parameters, and you can run it in the playground or put it in an experiment.
        </Empty>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, model, prompt or id" className="pl-8" />
            </div>
            {usedModels.length > 1 && (
              <Select value={modelFilter} onChange={setModelFilter} placeholder="All models" className="w-full sm:w-56"
                options={usedModels.map(([id, name]) => ({ value: id, label: name }))} />
            )}
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              Show archived{archivedCount ? ` (${archivedCount})` : ""}
            </label>
          </div>
          {!list.length ? <Empty title="No configurations match these filters" /> : (
            <Table head={["Configuration", "Model", "Prompt", "Parameters", "Format", "Processor", "Created"]}>
              {list.map((c) => (
                <tr key={c.id} className="cursor-pointer hover:bg-panel-2" onClick={() => setOpen(c.id)}>
                  <Td>
                    <div className="flex items-center gap-2 font-medium"><Workflow className="h-4 w-4 shrink-0 text-muted" />{c.name}</div>
                    <div className="mono mt-0.5 text-[11px] text-muted">{c.id}</div>
                    {c.archived && <Badge className="mt-1">archived</Badge>}
                  </Td>
                  <Td>
                    <div className="whitespace-nowrap">{c.model.display_name}</div>
                    <div className="text-xs text-muted">{c.model.provider}</div>
                  </Td>
                  <Td>
                    <Link href={`/prompts?version=${c.prompt.id}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap hover:text-accent">
                      {c.prompt.template_name} v{c.prompt.version}
                    </Link>
                    {c.prompt.status !== "published" && <div className="mt-1"><StatusBadge status={c.prompt.status} /></div>}
                  </Td>
                  <Td><ParamChips params={c.params} /></Td>
                  <Td>
                    <Badge tone={c.response_format === "json" ? "accent" : "neutral"}>{c.response_format}</Badge>
                    {c.output_schema && <div className="mt-1 text-[11px] text-muted">with schema</div>}
                  </Td>
                  <Td><Badge>{c.processor?.strategy ?? "auto"}</Badge></Td>
                  <Td className="whitespace-nowrap text-xs text-muted">{ago(c.created_at)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </>
      )}

      <ConfigDetailModal config={open} model={open ? modelById[open.model_id] : undefined} open={!!open} onClose={() => setOpen(null)}
        canEdit={canEdit} onArchived={() => { configs.refetch(); }} />
    </div>
  );
}

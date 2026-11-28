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
import { ProviderLogo } from "@/components/providers/provider-logo";
import { Badge, Chips, cn, Empty, ErrorBox, IconTile, Input, LinkButton, PageHeader, Select, Spinner, StatusBadge, Table, Td } from "@/components/ui";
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
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <Chips label="Archived configurations" value={showArchived ? "all" : "active"} onChange={(v) => setShowArchived(v === "all")}
              options={[
                { value: "active", label: "Active", count: all.length - archivedCount },
                { value: "all", label: "Including archived", count: all.length },
              ]} />
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              {usedModels.length > 1 && (
                <Select value={modelFilter} onChange={setModelFilter} placeholder="All models" className="w-full sm:w-56"
                  options={usedModels.map(([id, name]) => ({ value: id, label: name }))} />
              )}
              <div className="relative w-full sm:w-72">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, model, prompt or id" aria-label="Search configurations" className="pl-8" />
              </div>
            </div>
          </div>
          {!list.length ? <Empty title="No configurations match these filters" /> : (
            <Table head={["Configuration", "Model", "Prompt", "Parameters", "Format", "Processor", "Created"]}>
              {list.map((c) => (
                <tr key={c.id} className={cn("cursor-pointer", c.archived && "text-muted")} onClick={() => setOpen(c.id)}>
                  <Td>
                    <div className="flex items-center gap-2.5">
                      <IconTile icon={Workflow} size="sm" tone={c.archived ? "neutral" : "accent"} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">{c.name}{c.archived && <Badge>archived</Badge>}</div>
                        <div className="mono mt-0.5 text-[11px] text-muted">{c.id}</div>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <ProviderLogo kind={c.model.provider_kind} label={c.model.provider} size="sm" />
                      <div className="min-w-0">
                        <div className="whitespace-nowrap">{c.model.display_name}</div>
                        <div className="text-xs text-muted">{c.model.provider}</div>
                      </div>
                    </div>
                  </Td>
                  <Td>
                    <Link href={`/prompts?version=${c.prompt.id}`} onClick={(e) => e.stopPropagation()} className="whitespace-nowrap hover:text-accent">
                      {c.prompt.template_name} <span className="mono">v{c.prompt.version}</span>
                    </Link>
                    {c.prompt.status !== "published" && <div className="mt-1"><StatusBadge status={c.prompt.status} /></div>}
                  </Td>
                  <Td><ParamChips params={c.params} /></Td>
                  <Td>
                    <Badge tone={c.response_format === "json" ? "accent" : "neutral"}>{c.response_format}</Badge>
                    {c.output_schema && <div className="mt-1 text-[11px] text-muted">with schema</div>}
                  </Td>
                  <Td><Badge className="mono">{c.processor?.strategy ?? "auto"}</Badge></Td>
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

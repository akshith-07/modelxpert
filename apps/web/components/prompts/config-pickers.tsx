"use client";

import { Check, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { ProviderLogo } from "@/components/providers/provider-logo";
import { CAPABILITIES } from "@/components/providers/types";
import { Badge, Input, SectionLabel, Select, Tile, cn } from "@/components/ui";
import { AIModel, priceLabel, PromptTemplate } from "./types";

const capLabel = (c: string) => CAPABILITIES.find((x) => x.value === c)?.label ?? c;
const capTone = (c: string) => (c === "vision" ? "info" : c === "json_mode" ? "accent" : "neutral") as "info" | "accent" | "neutral";
const priceUnknown = (m: AIModel) => m.input_cost_per_mtok === null || m.output_cost_per_mtok === null || m.input_cost_per_mtok === undefined || m.output_cost_per_mtok === undefined;

/** Models grouped by provider, with capabilities and price (or "price unknown"). Disabled models are shown but not selectable. */
export function ModelPicker({ models, value, onChange }: { models: AIModel[]; value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const out = new Map<string, { kind: string; name: string; models: AIModel[] }>();
    const needle = q.trim().toLowerCase();
    for (const m of models) {
      if (needle && !`${m.display_name} ${m.model_id} ${m.provider_name}`.toLowerCase().includes(needle)) continue;
      const key = `${m.provider_name} · ${m.provider_kind}`;
      const g = out.get(key) ?? { kind: m.provider_kind, name: m.provider_name, models: [] };
      g.models.push(m);
      out.set(key, g);
    }
    return [...out.entries()];
  }, [models, q]);

  if (!models.length) {
    return <p className="text-sm text-muted">No models yet. Add a provider and its models in Model Providers first.</p>;
  }
  return (
    <div className="space-y-4">
      {models.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter models" aria-label="Filter models" className="pl-8" />
        </div>
      )}
      {!groups.length && <p className="text-sm text-muted">No models match.</p>}
      {groups.map(([provider, g]) => (
        <div key={provider}>
          <div className="mb-2 flex items-center gap-2">
            <ProviderLogo kind={g.kind} label={g.name} size="sm" />
            <SectionLabel className="mb-0 normal-case tracking-normal text-[12px]">{provider}</SectionLabel>
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            {g.models.map((m) => {
              const selected = m.id === value;
              const body = (
                <>
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[13.5px] font-semibold">{m.display_name}</span>
                      <span className="mono block truncate text-[11px] text-muted">{m.model_id}</span>
                    </span>
                    {selected ? <Check className="h-4 w-4 shrink-0 text-accent" /> : !m.enabled ? <Badge>disabled</Badge> : null}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-1">
                    {(m.capabilities ?? []).map((c) => <Badge key={c} tone={capTone(c)}>{capLabel(c)}</Badge>)}
                    {m.context_window ? <Badge className="tabular">{(m.context_window / 1000).toFixed(0)}k context</Badge> : null}
                  </span>
                  <span className={cn("tabular mt-1.5 block text-xs", priceUnknown(m) ? "text-warn" : "text-muted")}>{priceLabel(m)}</span>
                </>
              );
              return m.enabled ? (
                <Tile key={m.id} onClick={() => onChange(m.id)} active={selected} className={cn("h-full min-w-0", selected && "bg-accent-soft")}>
                  {body}{selected && <span className="sr-only"> (selected)</span>}
                </Tile>
              ) : (
                <Tile key={m.id} className="h-full min-w-0 cursor-not-allowed opacity-50">{body}</Tile>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Template then version. Archived versions are not selectable; drafts are allowed but flagged. */
export function PromptVersionPicker({ templates, value, onChange }: { templates: PromptTemplate[]; value: string; onChange: (id: string) => void }) {
  const owner = templates.find((t) => t.versions.some((v) => v.id === value));
  const [tid, setTid] = useState<string>(owner?.id ?? templates[0]?.id ?? "");
  const template = templates.find((t) => t.id === (owner?.id ?? tid));
  if (!templates.length) return <p className="text-sm text-muted">No prompt templates in this project. Create one in Prompt Studio first.</p>;
  return (
    <div className="space-y-3">
      <Select value={template?.id ?? ""} onChange={(id) => { setTid(id); onChange(""); }}
        options={templates.map((t) => ({ value: t.id, label: `${t.name} (${t.versions.length} versions)` }))} />
      {template && (
        <div className="grid gap-2 sm:grid-cols-2">
          {[...template.versions].reverse().map((v) => {
            const selected = v.id === value;
            const archived = v.status === "archived";
            const body = (
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="mono text-[13px] font-semibold">v{v.version}</span>
                    <Badge tone={v.status === "published" ? "good" : v.status === "draft" ? "warn" : "neutral"} dot>
                      {v.status === "published" ? "published · recommended" : v.status}
                    </Badge>
                  </span>
                  {v.notes && <span className="mt-0.5 line-clamp-1 block text-xs text-muted">{v.notes}</span>}
                  {v.variables.length > 0 && (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {v.variables.map((x) => <span key={x} className="mono rounded-[4px] bg-accent-soft px-[3px] text-[11px] text-accent">{`{{${x}}}`}</span>)}
                    </span>
                  )}
                </span>
                {selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
              </span>
            );
            return archived ? (
              <Tile key={v.id} className="h-full min-w-0 cursor-not-allowed px-3 py-2.5 opacity-50">{body}</Tile>
            ) : (
              <Tile key={v.id} onClick={() => onChange(v.id)} active={selected} className={cn("h-full min-w-0 px-3 py-2.5", selected && "bg-accent-soft")}>
                {body}{selected && <span className="sr-only"> (selected)</span>}
              </Tile>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** JSON object editor with live parse feedback. Returns undefined for empty input, null for invalid JSON. */
export function parseJsonObject(text: string): Record<string, unknown> | undefined | null {
  if (!text.trim()) return undefined;
  try {
    const v = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

export function jsonError(text: string): string | null {
  if (!text.trim()) return null;
  try {
    const v = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? null : "The schema must be a JSON object.";
  } catch (e) {
    return `Invalid JSON: ${(e as Error).message}`;
  }
}

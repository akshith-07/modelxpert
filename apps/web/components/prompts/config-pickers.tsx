"use client";

import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Input, Select, cn } from "@/components/ui";
import { AIModel, priceLabel, PromptTemplate } from "./types";

/** Models grouped by provider, with capabilities and price (or "price unknown"). Disabled models are shown but not selectable. */
export function ModelPicker({ models, value, onChange }: { models: AIModel[]; value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const out = new Map<string, AIModel[]>();
    const needle = q.trim().toLowerCase();
    for (const m of models) {
      if (needle && !`${m.display_name} ${m.model_id} ${m.provider_name}`.toLowerCase().includes(needle)) continue;
      const key = `${m.provider_name} · ${m.provider_kind}`;
      out.set(key, [...(out.get(key) ?? []), m]);
    }
    return [...out.entries()];
  }, [models, q]);

  if (!models.length) {
    return <p className="text-sm text-muted">No models yet. Add a provider and its models in Model Providers first.</p>;
  }
  return (
    <div className="space-y-3">
      {models.length > 6 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter models" />}
      {!groups.length && <p className="text-sm text-muted">No models match.</p>}
      {groups.map(([provider, ms]) => (
        <div key={provider}>
          <div className="mb-1.5 text-xs font-medium text-muted">{provider}</div>
          <div className="grid gap-2 md:grid-cols-2">
            {ms.map((m) => {
              const selected = m.id === value;
              return (
                <button key={m.id} type="button" disabled={!m.enabled} onClick={() => onChange(m.id)}
                  className={cn("rounded-lg border p-3 text-left text-sm transition disabled:cursor-not-allowed disabled:opacity-50",
                    selected ? "border-accent bg-accent-soft" : "hover:bg-panel-2")}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{m.display_name}</div>
                      <div className="mono truncate text-[11px] text-muted">{m.model_id}</div>
                    </div>
                    {selected ? <Check className="h-4 w-4 shrink-0 text-accent" /> : !m.enabled ? <Badge>disabled</Badge> : null}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {(m.capabilities ?? []).map((c) => <Badge key={c} tone={c === "vision" ? "info" : c === "json_mode" ? "accent" : "neutral"}>{c}</Badge>)}
                    {m.context_window ? <Badge>{(m.context_window / 1000).toFixed(0)}k context</Badge> : null}
                  </div>
                  <div className={cn("mt-1.5 text-xs", m.input_cost_per_mtok === null || m.output_cost_per_mtok === null ? "text-warn" : "text-muted")}>
                    {priceLabel(m)}
                  </div>
                </button>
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
    <div className="space-y-2">
      <Select value={template?.id ?? ""} onChange={(id) => { setTid(id); onChange(""); }}
        options={templates.map((t) => ({ value: t.id, label: `${t.name} (${t.versions.length} versions)` }))} />
      {template && (
        <div className="space-y-1.5">
          {[...template.versions].reverse().map((v) => {
            const selected = v.id === value;
            return (
              <button key={v.id} type="button" disabled={v.status === "archived"} onClick={() => onChange(v.id)}
                className={cn("flex w-full items-start justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50",
                  selected ? "border-accent bg-accent-soft" : "hover:bg-panel-2")}>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">v{v.version}</span>
                    <Badge tone={v.status === "published" ? "good" : v.status === "draft" ? "warn" : "neutral"}>
                      {v.status === "published" ? "published · recommended" : v.status}
                    </Badge>
                  </div>
                  {v.notes && <div className="mt-0.5 line-clamp-1 text-xs text-muted">{v.notes}</div>}
                  {v.variables.length > 0 && <div className="mono mt-0.5 text-[11px] text-muted">{v.variables.map((x) => `{{${x}}}`).join(" ")}</div>}
                </div>
                {selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" />}
              </button>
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

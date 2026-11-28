"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Callout, Empty, ErrorBox, Field, Input, Modal, Spinner } from "@/components/ui";
import { api, post } from "@/lib/api";
import { CapabilityPicker } from "./model-modal";
import { ModelRow, ProviderRow } from "./types";

type BulkResult = { created: ModelRow[]; skipped: { model_id: string; reason: string }[] };
const BULK_LIMIT = 200;

/** Lists the models the provider reports and registers the selected ones. */
export function DiscoverModal({ open, onClose, provider, canAdd }: { open: boolean; onClose: () => void; provider: ProviderRow; canAdd: boolean }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [caps, setCaps] = useState<string[]>(["text"]);

  const q = useQuery({
    queryKey: ["discover", provider.id], enabled: open, staleTime: 60_000, retry: false,
    queryFn: () => api<{ models: string[] }>(`/providers/${provider.id}/discover`),
  });

  useEffect(() => { if (open) { setSelected(new Set()); setFilter(""); setCaps(["text"]); } }, [open]);

  const registered = useMemo(() => new Set(provider.models.map((m) => m.model_id)), [provider.models]);
  const all = q.data?.models ?? [];
  const shown = all.filter((m) => m.toLowerCase().includes(filter.trim().toLowerCase()));
  const selectable = shown.filter((m) => !registered.has(m));

  const add = useMutation({
    // The API accepts up to 200 models per request; larger selections are sent in batches.
    mutationFn: async () => {
      const ids = [...selected];
      const out: BulkResult = { created: [], skipped: [] };
      for (let i = 0; i < ids.length; i += BULK_LIMIT) {
        const r = await post<BulkResult>(`/providers/${provider.id}/models/bulk`, {
          models: ids.slice(i, i + BULK_LIMIT).map((model_id) => ({ model_id, capabilities: caps })),
        });
        out.created.push(...r.created);
        out.skipped.push(...r.skipped);
      }
      return out;
    },
    onSuccess: (r) => {
      if (r.created.length) toast.success(`Added ${r.created.length} model${r.created.length === 1 ? "" : "s"}. Set prices to track cost.`);
      if (r.skipped.length) toast.message(`Skipped ${r.skipped.length}: ${r.skipped.map((s) => `${s.model_id} (${s.reason})`).join(", ")}`);
      qc.invalidateQueries({ queryKey: ["providers"] });
      qc.invalidateQueries({ queryKey: ["provider-usage"] });
      onClose();
    },
    onError: (e: Error) => {
      toast.error(e.message);
      // Earlier batches may already be saved: refresh so the list shows what was added.
      qc.invalidateQueries({ queryKey: ["providers"] });
    },
  });

  const toggle = (m: string) => setSelected((s) => { const n = new Set(s); if (n.has(m)) n.delete(m); else n.add(m); return n; });

  return (
    <Modal open={open} onClose={onClose} title={`Discover models on ${provider.name}`} wide>
      {q.isLoading ? <Spinner label="Asking the provider for its model list…" /> : q.error ? <ErrorBox error={q.error} /> : !all.length ? (
        <Empty title="No models reported">
          This provider did not return a model list (some providers don&apos;t support listing, or the key or base URL is wrong).
          Add model ids manually instead.
        </Empty>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Filter ${all.length} models`} className="pl-8" />
            </div>
            <Button size="sm" variant="secondary" disabled={!selectable.length}
              onClick={() => setSelected(new Set([...selected, ...selectable]))}>Select all shown</Button>
            <Button size="sm" variant="ghost" disabled={!selected.size} onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
          <div className="max-h-80 divide-y overflow-y-auto rounded-[12px] border bg-bg-elev">
            {shown.map((m) => {
              const has = registered.has(m);
              return (
                <label key={m} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-panel-2">
                  <input type="checkbox" className="accent-[var(--accent)]" disabled={has || !canAdd} checked={has || selected.has(m)} onChange={() => toggle(m)} />
                  <span className="mono min-w-0 flex-1 truncate text-xs">{m}</span>
                  {has && <Badge tone="good">added</Badge>}
                </label>
              );
            })}
            {!shown.length && <div className="px-3 py-4 text-center text-sm text-muted">No model matches “{filter}”.</div>}
          </div>
          {canAdd ? (
            <>
              <Field label="Capabilities for the selected models" hint="You can refine each model afterwards. Prices start as unknown.">
                <CapabilityPicker value={caps} onChange={setCaps} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={onClose}>Cancel</Button>
                <Button disabled={!selected.size || !caps.length} loading={add.isPending} onClick={() => add.mutate()}>
                  Add {selected.size || ""} model{selected.size === 1 ? "" : "s"}
                </Button>
              </div>
            </>
          ) : <Callout tone="info">Only admins can register models.</Callout>}
        </div>
      )}
    </Modal>
  );
}

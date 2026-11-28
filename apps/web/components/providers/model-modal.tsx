"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, cn, ErrorBox, Field, Input, Modal } from "@/components/ui";
import { patch, post } from "@/lib/api";
import { CAPABILITIES, ModelRow, parseOptionalNumber, ProviderRow } from "./types";

export function CapabilityPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const toggle = (c: string) => onChange(value.includes(c) ? value.filter((x) => x !== c) : [...value, c]);
  return (
    <div className="flex flex-wrap gap-1.5">
      {CAPABILITIES.map((c) => {
        const on = value.includes(c.value);
        return (
          <label key={c.value}
            className={cn("inline-flex h-[30px] cursor-pointer select-none items-center gap-1.5 rounded-full border px-3 text-[12.5px] transition",
              on ? "border-transparent bg-accent-soft font-medium text-accent" : "bg-panel text-text-2 hover:border-border-strong hover:text-text")}>
            <input type="checkbox" className="accent-[var(--accent)]" checked={on} onChange={() => toggle(c.value)} />
            {c.label}
          </label>
        );
      })}
    </div>
  );
}

type Props = { open: boolean; onClose: () => void; provider: ProviderRow; model?: ModelRow };

/** Add a model by id, or edit an existing model's metadata. Blank prices mean "unknown", never $0. */
export function ModelModal({ open, onClose, provider, model }: Props) {
  const qc = useQueryClient();
  const editing = !!model;
  const [modelId, setModelId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [caps, setCaps] = useState<string[]>(["text"]);
  const [ctxWin, setCtxWin] = useState("");
  const [inPrice, setInPrice] = useState("");
  const [outPrice, setOutPrice] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setModelId(model?.model_id ?? "");
    setDisplayName(model?.display_name ?? "");
    setCaps(model?.capabilities?.length ? model.capabilities : ["text"]);
    setCtxWin(model?.context_window ? String(model.context_window) : "");
    setInPrice(model?.input_cost_per_mtok === null || model?.input_cost_per_mtok === undefined ? "" : String(model.input_cost_per_mtok));
    setOutPrice(model?.output_cost_per_mtok === null || model?.output_cost_per_mtok === undefined ? "" : String(model.output_cost_per_mtok));
  }, [open, model]);

  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      if (editing) return patch(`/models/${model!.id}`, body);
      const res = await post<{ created: ModelRow[]; skipped: { model_id: string; reason: string }[] }>(
        `/providers/${provider.id}/models/bulk`, { models: [body] });
      if (!res.created.length) throw new Error(`${body.model_id} was not added: ${res.skipped[0]?.reason ?? "skipped"}.`);
      return res;
    },
    onSuccess: () => {
      toast.success(editing ? "Model updated" : "Model added");
      qc.invalidateQueries({ queryKey: ["providers"] });
      qc.invalidateQueries({ queryKey: ["provider-usage"] });
      onClose();
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const submit = () => {
    setFormError(null);
    const id = modelId.trim();
    if (!editing) {
      if (!id) return setFormError("Enter the provider's model id.");
      if (/\s/.test(id)) return setFormError("Model ids cannot contain spaces.");
    }
    if (!caps.length) return setFormError("Select at least one capability.");
    const cw = parseOptionalNumber(ctxWin, { integer: true, min: 1, label: "Context window" });
    const ip = parseOptionalNumber(inPrice, { min: 0, label: "Input price" });
    const op = parseOptionalNumber(outPrice, { min: 0, label: "Output price" });
    const err = cw.error || ip.error || op.error;
    if (err) return setFormError(err);
    const body: Record<string, unknown> = {
      display_name: displayName.trim() || (editing ? model!.model_id : id),
      capabilities: caps, context_window: cw.value, input_cost_per_mtok: ip.value, output_cost_per_mtok: op.value,
    };
    if (!editing) body.model_id = id;
    save.mutate(body);
  };

  const oneSidedPrice = (inPrice.trim() === "") !== (outPrice.trim() === "");

  return (
    <Modal open={open} onClose={onClose} title={editing ? `Edit ${model!.display_name}` : `Add a model to ${provider.name}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Model id" hint={editing ? "Model ids are fixed: configurations refer to them." : "Exactly as the provider names it."}>
            <Input value={modelId} disabled={editing} onChange={(e) => setModelId(e.target.value)} placeholder="e.g. gpt-4.1-mini" className="mono" autoFocus={!editing} />
          </Field>
          <Field label="Display name">
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Defaults to the model id" maxLength={200} />
          </Field>
        </div>
        <Field label="Capabilities" hint="Used to block inputs a model cannot handle, e.g. images on a text-only model.">
          <CapabilityPicker value={caps} onChange={setCaps} />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Context window (tokens)"><Input inputMode="numeric" value={ctxWin} onChange={(e) => setCtxWin(e.target.value)} placeholder="unknown" /></Field>
          <Field label="Input $ / 1M tokens"><Input inputMode="decimal" value={inPrice} onChange={(e) => setInPrice(e.target.value)} placeholder="unknown" /></Field>
          <Field label="Output $ / 1M tokens"><Input inputMode="decimal" value={outPrice} onChange={(e) => setOutPrice(e.target.value)} placeholder="unknown" /></Field>
        </div>
        <p className="text-xs text-muted">
          Leave a price blank if you don&apos;t know it. ModelXpert then uses its built-in price list if it knows the model;
          otherwise cost is shown as unknown, never as $0.
          {oneSidedPrice && <span className="text-warn"> Both prices are needed to compute cost from these fields.</span>}
        </p>
        <ErrorBox error={formError ? new Error(formError) : null} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{editing ? "Save" : "Add model"}</Button>
        </div>
      </form>
    </Modal>
  );
}

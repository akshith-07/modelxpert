"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button, Callout, ErrorBox, Field, Input, Modal, Select, Spinner, Textarea } from "@/components/ui";
import { api, post } from "@/lib/api";
import type { ConfigSummary, DeploymentView } from "./types";

const OPERATORS = ["EQUAL", "NOT_EQUAL", "IN", "CONTAINS", "NOT_CONTAINS", "GREATER_THAN", "LESS_THAN", "REGEX", "IS_SET", "IS_NOT_SET"];
const USABLE = ["running", "analysing", "paused", "completed", "processing"];

export function ReleaseForm({ open, onClose, projectId, view, initial }: {
  open: boolean; onClose: () => void; projectId: string; view: DeploymentView;
  initial?: { experimentId?: string; configId?: string };
}) {
  const qc = useQueryClient();
  const hasStable = !!view.deployment?.stable_config_id;
  const [experimentId, setExperimentId] = useState(initial?.experimentId ?? "");
  const [configId, setConfigId] = useState(initial?.configId ?? "");
  const [strategy, setStrategy] = useState(hasStable ? "canary" : "full");
  const [pctValue, setPct] = useState("10");
  const [stages, setStages] = useState("5, 25, 50, 100");
  const [prop, setProp] = useState("");
  const [op, setOp] = useState("EQUAL");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (open) {
      setExperimentId(initial?.experimentId ?? "");
      setConfigId(initial?.configId ?? "");
      setStrategy(hasStable ? "canary" : "full");
    }
  }, [open, initial?.experimentId, initial?.configId, hasStable]);

  const experiments = useQuery({
    queryKey: ["experiments", projectId], enabled: open,
    queryFn: () => api<any[]>(`/projects/${projectId}/experiments`),
  });
  const configs = useQuery({
    queryKey: ["configs", projectId], enabled: open,
    queryFn: () => api<ConfigSummary[]>(`/projects/${projectId}/configs`),
  });
  const exp = (experiments.data ?? []).find((e) => e.id === experimentId);
  const configOptions = useMemo(() => {
    const all = configs.data ?? [];
    const allowed = exp ? all.filter((c) => exp.variants.some((v: any) => v.config_id === c.id)) : all;
    return allowed.filter((c) => c.id !== view.deployment?.stable_config_id).map((c) => {
      const v = exp?.variants.find((x: any) => x.config_id === c.id);
      return { value: c.id, label: `${c.name}${v ? ` (variant ${v.key}${v.is_control ? ", control" : ""})` : ""}` };
    });
  }, [configs.data, exp, view.deployment?.stable_config_id]);

  const create = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { config_id: configId, experiment_id: experimentId || null, strategy, note };
      if (strategy === "canary") body.target_pct = Number(pctValue);
      if (strategy === "gradual") body.stages = stages.split(",").map((s) => Number(s.trim())).filter((n) => !Number.isNaN(n));
      if (strategy === "segment") body.segment = { conditions: [{ property: prop.trim(), operator: op, value: ["IS_SET", "IS_NOT_SET"].includes(op) ? null : value }] };
      return post(`/projects/${projectId}/releases`, body);
    },
    onSuccess: () => {
      toast.success("Release requested: an admin must approve it");
      qc.invalidateQueries({ queryKey: ["releases", projectId] });
      qc.invalidateQueries({ queryKey: ["deployment", projectId] });
      qc.invalidateQueries({ queryKey: ["deployment-events", projectId] });
      onClose();
    },
  });

  const strategies = [
    { value: "full", label: "Full: replace the stable configuration (100%)" },
    ...(hasStable ? [
      { value: "canary", label: "Canary: send a fixed % of identities to the candidate" },
      { value: "gradual", label: "Gradual: predefined stages, advanced by hand" },
      { value: "segment", label: "Segment: candidate for identities matching traits" },
    ] : []),
  ];
  const usableExperiments = (experiments.data ?? []).filter((e) => USABLE.includes(e.status));
  const valid = !!configId && (strategy !== "canary" || (Number(pctValue) > 0 && Number(pctValue) < 100))
    && (strategy !== "segment" || (prop.trim() && (["IS_SET", "IS_NOT_SET"].includes(op) || value.trim())));

  return (
    <Modal open={open} onClose={onClose} title="Request a release" wide>
      {experiments.isLoading || configs.isLoading ? <Spinner /> : (
        <div className="space-y-3">
          <Callout tone="info">
            A release request snapshots the experiment evidence (decision, guardrails, sample size). It changes nothing until
            an admin approves it.{!hasStable && " This project has no stable configuration yet, so the first release must be a full release."}
          </Callout>
          <Field label="Experiment evidence" hint="Pick the experiment the configuration won (or was tested) in. Releases without evidence need an explicit justification from the approver.">
            <Select value={experimentId} onChange={(v) => { setExperimentId(v); setConfigId(""); }} placeholder="No experiment (not recommended)"
              options={usableExperiments.map((e) => ({ value: e.id, label: `${e.name} · ${e.status}${e.mode === "live" ? " · live" : ""}` }))} />
          </Field>
          <Field label="Configuration to release">
            <Select value={configId} onChange={setConfigId} placeholder="Select a configuration" options={configOptions} />
          </Field>
          {configOptions.length === 0 && <Callout tone="warn">No eligible configuration{exp ? " in this experiment" : ""} (the current stable configuration is excluded).</Callout>}
          <Field label="Strategy"><Select value={strategy} onChange={setStrategy} options={strategies} /></Field>
          {strategy === "canary" && (
            <Field label="Candidate traffic %" hint="Between 0 and 100 (exclusive). Flagsmith assigns identities consistently.">
              <Input type="number" min={0.1} max={99.9} step={0.1} value={pctValue} onChange={(x) => setPct(x.target.value)} />
            </Field>
          )}
          {strategy === "gradual" && (
            <Field label="Stages (%)" hint="Strictly increasing, ending at 100. The first stage applies on approval; each next stage needs an explicit Advance.">
              <Input value={stages} onChange={(x) => setStages(x.target.value)} />
            </Field>
          )}
          {strategy === "segment" && (
            <div className="grid gap-3 rounded-[12px] border bg-panel-2 p-3.5 md:grid-cols-3">
              <Field label="Trait"><Input placeholder="plan" value={prop} onChange={(x) => setProp(x.target.value)} /></Field>
              <Field label="Operator"><Select value={op} onChange={setOp} options={OPERATORS.map((o) => ({ value: o, label: o.toLowerCase().replaceAll("_", " ") }))} /></Field>
              <Field label="Value"><Input placeholder="enterprise" disabled={["IS_SET", "IS_NOT_SET"].includes(op)} value={value} onChange={(x) => setValue(x.target.value)} /></Field>
              <p className="text-xs text-muted md:col-span-3">Gateway callers pass traits in the request body (<span className="mono">traits</span>). Flagsmith evaluates the segment.</p>
            </div>
          )}
          <Field label="Note for the approver (optional)"><Textarea value={note} onChange={(x) => setNote(x.target.value)} className="min-h-16 font-sans text-sm" /></Field>
          <ErrorBox error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button disabled={!valid} loading={create.isPending} onClick={() => create.mutate()}>Request release</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

"use client";

import { useMutation } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Callout, ErrorBox, Field, Input, Modal, Segmented, Select, Textarea } from "@/components/ui";
import { del, post } from "@/lib/api";
import {
  fromKV, ImportResult, KeyValueEditor, KV, parseValue, SPLIT_OPTIONS, ValueEditor, ValueMode, VersionSummary,
} from "./shared";

// ---------------------------------------------------------------- manual sample entry

export function AddSampleModal({ open, versionId, onClose, onAdded }: {
  open: boolean; versionId: string; onClose: () => void; onAdded: () => void;
}) {
  const [extId, setExtId] = useState("");
  const [kind, setKind] = useState<"text" | "structured">("text");
  const [input, setInput] = useState("");
  const [expected, setExpected] = useState("");
  const [mode, setMode] = useState<ValueMode>("text");
  const [meta, setMeta] = useState<KV[]>([]);
  const [split, setSplit] = useState("");
  const [keepOpen, setKeepOpen] = useState(false);

  const clear = (keepMeta: boolean) => {
    setExtId(""); setInput(""); setExpected("");
    if (!keepMeta) { setMeta([]); setSplit(""); }
  };

  const structured = kind === "structured" ? parseValue(input, "json") : null;
  const parsedExpected = parseValue(expected, mode);
  const parsedMeta = fromKV(meta);
  const inputError = !input.trim() ? null : structured?.error ?? null;

  const add = useMutation({
    mutationFn: () => {
      const sample: Record<string, unknown> = {
        input: kind === "text" ? { type: "text", text: input } : { type: "structured", structured_data: structured!.value },
        expected_output: parsedExpected.value, metadata: parsedMeta.value, split: split || null,
      };
      if (extId.trim()) sample.id = extId.trim();
      return post<ImportResult>(`/dataset-versions/${versionId}/samples`, { samples: [sample] });
    },
    onSuccess: (r) => {
      if (r.duplicates_skipped) {
        toast.warning("Not added: a sample with this id or identical input already exists in this version.");
        return;
      }
      toast.success("Sample added");
      onAdded();
      if (keepOpen) clear(true); else { clear(false); onClose(); }
    },
  });

  const valid = !!input.trim() && !inputError && !parsedExpected.error && !parsedMeta.error;
  return (
    <Modal open={open} onClose={onClose} title="Add a sample" wide>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Sample id" hint="Optional. Generated when empty."><Input value={extId} onChange={(e) => setExtId(e.target.value)} placeholder="e.g. ticket-0421" /></Field>
          <div>
            <span className="mb-1.5 block text-[12.5px] font-medium text-text-2">Input kind</span>
            <Segmented label="Input kind" value={kind} onChange={setKind} className="h-9 items-center"
              options={[{ value: "text", label: "Text" }, { value: "structured", label: "Structured JSON" }]} />
          </div>
          <Field label="Split"><Select value={split} onChange={setSplit} options={SPLIT_OPTIONS} placeholder="Unassigned" /></Field>
        </div>
        <Field label={kind === "text" ? "Input text" : "Input JSON"}>
          <Textarea value={input} onChange={(e) => setInput(e.target.value)} className="min-h-32"
            placeholder={kind === "text" ? "The text the model will receive" : '{"field": "value"}'} />
          {inputError && <span className="mt-1 block text-xs text-bad">{inputError}</span>}
        </Field>
        <Field label="Expected output">
          <ValueEditor text={expected} mode={mode} onText={setExpected} onMode={setMode} error={parsedExpected.error}
            placeholder="Optional. Leave empty for an unlabelled sample." />
        </Field>
        <Field label="Metadata">
          <KeyValueEditor rows={meta} onChange={setMeta} />
          {parsedMeta.error && <span className="mt-1 block text-xs text-bad">{parsedMeta.error}</span>}
        </Field>
        <ErrorBox error={add.error} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={keepOpen} onChange={(e) => setKeepOpen(e.target.checked)} />
            Keep open to add another (metadata and split are kept)
          </label>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button disabled={!valid} loading={add.isPending} onClick={() => add.mutate()}>Add sample</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- split assignment

type SplitResult = { assigned: number; counts: Record<string, number>; seed: number };

export function SplitModal({ open, versionId, summary, onClose, onDone }: {
  open: boolean; versionId: string; summary: VersionSummary | undefined; onClose: () => void; onDone: () => void;
}) {
  const [pcts, setPcts] = useState({ train: "80", dev: "10", test: "10" });
  const [seed, setSeed] = useState("");
  const [stratify, setStratify] = useState("");
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => { if (open) setConfirmClear(false); }, [open]);

  const nums = { train: Number(pcts.train || 0), dev: Number(pcts.dev || 0), test: Number(pcts.test || 0) };
  const total = nums.train + nums.dev + nums.test;
  const badNumber = Object.values(nums).some((n) => Number.isNaN(n) || n < 0 || n > 100);
  const seedNum = seed.trim() === "" ? null : Number(seed);
  const badSeed = seedNum !== null && (!Number.isInteger(seedNum) || seedNum < 0);
  const error = badNumber ? "Percentages must be between 0 and 100." : Math.abs(total - 100) > 0.001 ? `Percentages add up to ${total}%, not 100%.` :
    badSeed ? "Seed must be a whole number ≥ 0." : null;
  const assigned = Object.entries(summary?.splits ?? {}).filter(([k]) => k !== "unassigned").reduce((a, [, n]) => a + n, 0);
  const unassigned = summary?.splits.unassigned ?? 0;

  const run = useMutation({
    mutationFn: () => post<SplitResult>(`/dataset-versions/${versionId}/split`, {
      train: nums.train / 100, dev: nums.dev / 100, test: nums.test / 100, seed: seedNum,
      stratify_by: stratify || null, only_unassigned: onlyUnassigned,
    }),
    onSuccess: (r) => {
      toast.success(`Assigned ${r.assigned} samples: ${r.counts.train} train · ${r.counts.dev} dev · ${r.counts.test} test (seed ${r.seed})`);
      onDone(); onClose();
    },
  });
  const clear = useMutation({
    mutationFn: () => del<{ cleared: number }>(`/dataset-versions/${versionId}/split`),
    onSuccess: (r) => { toast.success(`Cleared the split on ${r.cleared} samples`); onDone(); onClose(); },
  });

  return (
    <Modal open={open} onClose={onClose} title="Assign train / dev / test splits">
      <div className="space-y-4">
        <p className="text-xs text-muted">
          Samples are shuffled randomly and divided by these proportions. Use the same seed to reproduce a split.
          {summary && <> Currently {assigned.toLocaleString()} assigned, {unassigned.toLocaleString()} unassigned.</>}
        </p>
        <div className="grid grid-cols-3 gap-3">
          {(["train", "dev", "test"] as const).map((k) => (
            <Field key={k} label={`${k} %`}>
              <Input type="number" min={0} max={100} value={pcts[k]} onChange={(e) => setPcts({ ...pcts, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Seed" hint="Optional. A random seed is chosen and reported when empty.">
            <Input value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="e.g. 42" inputMode="numeric" />
          </Field>
          <Field label="Stratify by metadata" hint="Keeps proportions within each value of this field.">
            <Select value={stratify} onChange={setStratify} placeholder="No stratification"
              options={Object.keys(summary?.metadata_summary ?? {}).map((k) => ({ value: k, label: k }))} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={onlyUnassigned} onChange={(e) => setOnlyUnassigned(e.target.checked)} />
          Only split unassigned samples (keep existing assignments)
        </label>
        {error && <p className="text-xs text-bad">{error}</p>}
        <ErrorBox error={run.error || clear.error} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {assigned > 0 ? (
            confirmClear ? (
              <div className="flex items-center gap-2 text-xs">
                <span>Unassign all {assigned.toLocaleString()} samples?</span>
                <Button size="sm" variant="danger" loading={clear.isPending} onClick={() => clear.mutate()}>Clear</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>Keep</Button>
              </div>
            ) : <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)}>Clear all splits</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button disabled={!!error} loading={run.isPending} onClick={() => run.mutate()}>Assign splits</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- freeze confirmation

export function FreezeModal({ open, versionId, versionLabel, summary, onClose, onFrozen }: {
  open: boolean; versionId: string; versionLabel: string; summary: VersionSummary | undefined; onClose: () => void; onFrozen: () => void;
}) {
  const freeze = useMutation({
    mutationFn: () => post(`/dataset-versions/${versionId}/freeze`),
    onSuccess: () => { toast.success(`${versionLabel} frozen`); onFrozen(); onClose(); },
  });
  const total = summary?.total ?? 0;
  return (
    <Modal open={open} onClose={onClose} title={`Freeze ${versionLabel}?`}>
      <div className="space-y-4 text-sm">
        <Callout tone="info" icon={Lock} title="Frozen versions are immutable">
          Frozen versions are required for experiments. After freezing, samples, expected outputs, metadata and splits
          can no longer change; create a new version to keep editing.
        </Callout>
        {summary && (
          <ul className="space-y-1 text-xs">
            <li><b className="tabular">{total.toLocaleString()}</b> samples will be frozen.</li>
            <li className={summary.unlabelled ? "text-warn" : ""}>
              {summary.unlabelled
                ? <><b>{summary.unlabelled.toLocaleString()}</b> samples have no expected output. Reference-based evaluators will report them as unknown, never as pass or fail.</>
                : "Every sample has an expected output."}
            </li>
            {(summary.splits.unassigned ?? 0) > 0 && (summary.splits.unassigned ?? 0) < total && (
              <li className="text-warn"><b>{summary.splits.unassigned.toLocaleString()}</b> samples have no split assigned.</li>
            )}
          </ul>
        )}
        {total === 0 && <ErrorBox error={new Error("Add samples before freezing.")} />}
        <ErrorBox error={freeze.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={total === 0} loading={freeze.isPending} onClick={() => freeze.mutate()}><Lock className="h-4 w-4" /> Freeze version</Button>
        </div>
      </div>
    </Modal>
  );
}

"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, Copy, Lock, Save, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Callout, Card, Empty, Field, Input, Modal, SectionLabel, Segmented, StatusBadge, Tabs, Textarea } from "@/components/ui";
import { patch, post } from "@/lib/api";
import { ago } from "@/lib/format";
import { FewShotEditor } from "./few-shot-editor";
import { PromptCode } from "./prompt-code";
import { RenderPreview } from "./render-preview";
import { BUILTIN_VARIABLES, detectVariables, FewShot, PromptTemplate, PromptVersion, VersionCounts } from "./types";
import { VersionUsagePanel } from "./usage-panels";
import { VersionDiff } from "./version-diff";

type Draft = { system_prompt: string; user_template: string; few_shot: FewShot[]; notes: string; tags: string };

const toDraft = (v: PromptVersion): Draft => ({
  system_prompt: v.system_prompt ?? "", user_template: v.user_template ?? "", few_shot: v.few_shot ?? [],
  notes: v.notes ?? "", tags: (v.tags ?? []).join(", "),
});
const parseTags = (s: string) => [...new Set(s.split(",").map((t) => t.trim()).filter(Boolean))];
const body = (d: Draft) => ({ system_prompt: d.system_prompt, user_template: d.user_template, few_shot: d.few_shot, notes: d.notes, tags: parseTags(d.tags) });

export type PanelTab = "editor" | "preview" | "compare" | "usage";

export function VersionPanel({ projectId, template, version, templates, counts, canEdit, tab, onTab, onChanged, onSelectVersion }: {
  projectId: string; template: PromptTemplate; version: PromptVersion; templates: PromptTemplate[];
  counts?: VersionCounts; canEdit: boolean; tab: PanelTab; onTab: (t: PanelTab) => void;
  onChanged: () => Promise<unknown> | void; onSelectVersion: (id: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(version));
  const [confirm, setConfirm] = useState<null | "publish" | "archive">(null);
  const [view, setView] = useState<"edit" | "read">("edit");
  const qc = useQueryClient();
  // Reset only when the stored content changes (another version selected, or a save landed), not on every refetch.
  const signature = `${version.id}:${version.status}:${JSON.stringify(body(toDraft(version)))}`;
  useEffect(() => { setDraft(toDraft(version)); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = canEdit && version.status === "draft";
  const dirty = useMemo(() => JSON.stringify(body(draft)) !== JSON.stringify(body(toDraft(version))), [draft, version]);
  const vars = detectVariables(draft.system_prompt, draft.user_template);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const fewShotIssues = draft.few_shot.filter((ex) => [ex.input, ex.output].some((x) => x === undefined || x === null || x === "")).length;

  const save = useMutation({
    mutationFn: () => patch<PromptVersion>(`/prompt-versions/${version.id}`, body(draft)),
    onSuccess: async () => { toast.success(`Saved draft v${version.version}`); await onChanged(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const publish = useMutation({
    mutationFn: async () => {
      if (dirty) await patch(`/prompt-versions/${version.id}`, body(draft));
      return post<PromptVersion>(`/prompt-versions/${version.id}/publish`);
    },
    onSuccess: async () => {
      setConfirm(null); toast.success(`Published ${template.name} v${version.version}`);
      qc.invalidateQueries({ queryKey: ["configs", projectId] }); // configurations show their prompt's status
      await onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const archive = useMutation({
    mutationFn: () => post<PromptVersion>(`/prompt-versions/${version.id}/archive`),
    onSuccess: async () => {
      setConfirm(null); toast.success(`Archived v${version.version}`);
      qc.invalidateQueries({ queryKey: ["configs", projectId] });
      await onChanged();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const branch = useMutation({
    mutationFn: () => post<PromptVersion>(`/prompt-versions/${version.id}/new-version`, {}),
    onSuccess: async (nv) => { toast.success(`Created draft v${nv.version} from v${version.version}`); await onChanged(); onSelectVersion(nv.id); onTab("editor"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const usedBy = counts ? counts.configurations + counts.experiments + counts.deployments : 0;

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[16px] font-semibold tracking-tight">{template.name} <span className="mono text-muted">v{version.version}</span></h2>
            <StatusBadge status={version.status} />
            {dirty && <Badge tone="warn">unsaved changes</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted">
            Created {ago(version.created_at)}{version.published_at ? ` · published ${ago(version.published_at)}` : ""}
            {counts && ` · ${counts.configurations} configuration${counts.configurations === 1 ? "" : "s"} · ${counts.experiments} experiment${counts.experiments === 1 ? "" : "s"}`}
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {version.status === "draft" && (
              <>
                <Button variant="secondary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}><Save className="h-4 w-4" /> Save draft</Button>
                <Button onClick={() => setConfirm("publish")}><Send className="h-4 w-4" /> Publish</Button>
              </>
            )}
            <Button variant="secondary" loading={branch.isPending} onClick={() => branch.mutate()}
              title={dirty ? "Starts from the last saved content of this version" : undefined}>
              <Copy className="h-4 w-4" /> New version from v{version.version}
            </Button>
            {version.status !== "archived" && (
              <Button variant="ghost" onClick={() => setConfirm("archive")}><Archive className="h-4 w-4" /> Archive</Button>
            )}
          </div>
        )}
      </div>

      <Tabs value={tab} onChange={(v) => onTab(v as PanelTab)} tabs={[
        { value: "editor", label: "Editor" },
        { value: "preview", label: "Render preview" },
        { value: "compare", label: "Compare versions" },
        { value: "usage", label: <span>Usage{usedBy ? <Badge className="ml-1.5" tone="info">{usedBy}</Badge> : null}</span> },
      ]} />

      {tab === "editor" && (
        <div className="space-y-4">
          {version.status !== "draft" && (
            <Callout tone="info" icon={Lock}>
              {version.status === "published"
                ? "Published versions are immutable, so configurations and experiments that reference this version stay reproducible."
                : "Archived versions are read-only and cannot be chosen for new configurations."}
              {canEdit && " To change it, create a new version from it."}
            </Callout>
          )}
          {!canEdit && version.status === "draft" && (
            <Callout tone="info" icon={Lock}>You need the engineer role or higher to edit prompts.</Callout>
          )}
          {editable && (
            <div className="flex justify-end">
              <Segmented size="sm" label="Editor view" value={view} onChange={setView}
                options={[{ value: "edit", label: "Edit" }, { value: "read", label: "Highlighted", title: "Read-only view with line numbers and highlighted variables" }]} />
            </div>
          )}
          <Card title="System prompt">
            {editable && view === "edit" ? (
              <Textarea value={draft.system_prompt} onChange={(e) => set("system_prompt", e.target.value)}
                className="min-h-48 bg-bg-elev" placeholder="Instructions for the model (optional)" aria-label="System prompt" />
            ) : <PromptCode text={draft.system_prompt} empty="No system prompt." label="System prompt" />}
          </Card>
          <Card title="User message template" subtitle="Sent after the few-shot examples. Use {{input}} where the sample goes.">
            {editable && view === "edit" ? (
              <Textarea value={draft.user_template} onChange={(e) => set("user_template", e.target.value)}
                className="min-h-28 bg-bg-elev" placeholder="{{input}}" aria-label="User message template" />
            ) : <PromptCode text={draft.user_template} empty="Empty user template." label="User message template" />}
            <div className="mt-4">
              <SectionLabel>Detected variables</SectionLabel>
              {vars.length ? (
                <div className="flex flex-wrap gap-1.5">{vars.map((v) => <Badge key={v} tone="accent" className="mono">{`{{${v}}}`}</Badge>)}</div>
              ) : <Callout tone="warn">No variables found. Without {"{{input}}"} the sample content is never sent to the model.</Callout>}
              {vars.length > 0 && !vars.some((v) => v === "input" || v === "input_data") && (
                <Callout tone="warn" className="mt-2">Neither {"{{input}}"} nor {"{{input_data}}"} is used. That is only correct for structured inputs whose fields you reference directly.</Callout>
              )}
              <details className="mt-3 text-xs text-muted">
                <summary className="cursor-pointer hover:text-text">Available variables</summary>
                <ul className="mt-1.5 space-y-1 pl-1">{BUILTIN_VARIABLES.map((b) => (
                  <li key={b.name}><code className="mono rounded-[4px] bg-accent-soft px-[3px] text-accent">{`{{${b.name}}}`}</code>: {b.help}</li>))}
                </ul>
              </details>
            </div>
          </Card>
          <Card title="Few-shot examples" subtitle={fewShotIssues ? `${fewShotIssues} example(s) have an empty input or output.` : undefined}>
            <FewShotEditor value={draft.few_shot} onChange={(v) => set("few_shot", v)} readOnly={!editable} />
          </Card>
          <Card title="Version notes">
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Notes" hint="What changed and why. Shown in the version history.">
                <Input readOnly={!editable} value={draft.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. Added label definitions" />
              </Field>
              <Field label="Tags" hint="Comma separated.">
                <Input readOnly={!editable} value={draft.tags} onChange={(e) => set("tags", e.target.value)} placeholder="e.g. concise, v2-rules" />
              </Field>
            </div>
          </Card>
          {editable && (
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={!dirty} onClick={() => setDraft(toDraft(version))}>Discard changes</Button>
              <Button variant="secondary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}><Save className="h-4 w-4" /> Save draft</Button>
            </div>
          )}
        </div>
      )}

      {tab === "preview" && (
        <RenderPreview projectId={projectId} version={version}
          draft={version.status === "draft" && dirty ? { system_prompt: draft.system_prompt, user_template: draft.user_template, few_shot: draft.few_shot } : undefined} />
      )}
      {tab === "compare" && (
        templates.flatMap((t) => t.versions).length < 2
          ? <Empty title="Nothing to compare yet">Create a second version to compare.</Empty>
          : <VersionDiff templates={templates} current={version} />
      )}
      {tab === "usage" && <VersionUsagePanel versionId={version.id} canEdit={canEdit} />}

      <Modal open={confirm === "publish"} onClose={() => setConfirm(null)} title={`Publish ${template.name} v${version.version}?`}>
        <div className="space-y-3 text-sm">
          <p>Published versions are <b>immutable</b>. After publishing, the system prompt, user template, few-shot examples, notes and tags of v{version.version} can never change.</p>
          <p className="text-muted">AI configurations and Flagsmith experiments reference this exact version, so their results stay reproducible. To change the prompt later, create a new version.</p>
          {dirty && <p className="text-warn">Your unsaved changes will be saved first.</p>}
          {vars.length === 0 && <p className="text-warn">This version has no variables, so every request sends the same text.</p>}
          {fewShotIssues > 0 && <p className="text-warn">{fewShotIssues} few-shot example(s) have an empty input or output.</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button loading={publish.isPending} onClick={() => publish.mutate()}><Send className="h-4 w-4" /> Publish v{version.version}</Button>
          </div>
        </div>
      </Modal>
      <Modal open={confirm === "archive"} onClose={() => setConfirm(null)} title={`Archive ${template.name} v${version.version}?`}>
        <div className="space-y-3 text-sm">
          <p>Archived versions stay attached to the configurations that already use them, so history is kept, but they can no longer be chosen for new configurations.</p>
          {counts && counts.active_experiments > 0 && (
            <p className="text-warn">{counts.active_experiments} active experiment(s) still use this version. Archiving does not stop them.</p>
          )}
          {version.status === "draft" && dirty && <p className="text-warn">Unsaved changes will be discarded.</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" loading={archive.isPending} onClick={() => archive.mutate()}><Archive className="h-4 w-4" /> Archive</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

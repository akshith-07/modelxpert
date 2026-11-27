"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, ErrorBox, Field, Input, Modal, Select, Textarea } from "@/components/ui";
import { patch, post } from "@/lib/api";
import { detectVariables, PromptTemplate } from "./types";

export function NewTemplateModal({ open, onClose, projectId, onCreated }: {
  open: boolean; onClose: () => void; projectId: string; onCreated: (t: PromptTemplate) => void;
}) {
  const [f, setF] = useState({ name: "", description: "", system_prompt: "", user_template: "{{input}}" });
  useEffect(() => { if (open) setF({ name: "", description: "", system_prompt: "", user_template: "{{input}}" }); }, [open]);
  const m = useMutation({
    mutationFn: () => post<PromptTemplate>(`/projects/${projectId}/prompts`, { ...f, name: f.name.trim(), few_shot: [] }),
    onSuccess: (t) => { toast.success(`Created ${t.name} (v1 draft)`); onCreated(t); onClose(); },
  });
  const vars = detectVariables(f.system_prompt, f.user_template);
  return (
    <Modal open={open} onClose={onClose} title="New prompt template" wide>
      <div className="space-y-3">
        <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Ticket router" autoFocus /></Field>
        <Field label="Description (optional)"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="System prompt (optional)"><Textarea value={f.system_prompt} onChange={(e) => setF({ ...f, system_prompt: e.target.value })} /></Field>
        <Field label="User message template" hint={vars.length ? `Variables: ${vars.map((v) => `{{${v}}}`).join(", ")}` : "Use {{input}} where the sample goes."}>
          <Textarea value={f.user_template} onChange={(e) => setF({ ...f, user_template: e.target.value })} className="min-h-16" />
        </Field>
        <p className="text-xs text-muted">The template starts with v1 as a draft. You can add few-shot examples, preview it and publish it next.</p>
        <ErrorBox error={m.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.name.trim()} loading={m.isPending} onClick={() => m.mutate()}>Create template</Button>
        </div>
      </div>
    </Modal>
  );
}

export function CloneTemplateModal({ open, onClose, template, projects, currentProjectId, onCloned }: {
  open: boolean; onClose: () => void; template: PromptTemplate; projects: { id: string; name: string }[];
  currentProjectId: string; onCloned: (t: PromptTemplate, projectId: string) => void;
}) {
  const latestPublished = [...template.versions].reverse().find((v) => v.status === "published") ?? template.versions.at(-1);
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [target, setTarget] = useState(currentProjectId);
  useEffect(() => {
    if (open) { setName(`${template.name} (copy)`); setSource(latestPublished?.id ?? ""); setTarget(currentProjectId); }
  }, [open, template.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: () => post<PromptTemplate>(`/prompts/${template.id}/clone`, { name: name.trim(), source_version_id: source || undefined, project_id: target }),
    onSuccess: (t) => { toast.success(`Cloned into ${t.name}`); onCloned(t, target); onClose(); },
  });
  return (
    <Modal open={open} onClose={onClose} title={`Clone ${template.name}`}>
      <div className="space-y-3">
        <Field label="New template name"><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Copy from version" hint="The copy starts as v1 draft with this version's content, few-shot examples and tags.">
          <Select value={source} onChange={setSource}
            options={template.versions.map((v) => ({ value: v.id, label: `v${v.version} · ${v.status}${v.notes ? ` · ${v.notes.slice(0, 50)}` : ""}` }))} />
        </Field>
        {projects.length > 1 && (
          <Field label="Into project">
            <Select value={target} onChange={setTarget} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
          </Field>
        )}
        <ErrorBox error={m.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim() || !source} loading={m.isPending} onClick={() => m.mutate()}>Clone</Button>
        </div>
      </div>
    </Modal>
  );
}

export function EditTemplateModal({ open, onClose, template, onSaved }: {
  open: boolean; onClose: () => void; template: PromptTemplate; onSaved: () => void;
}) {
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description);
  useEffect(() => { if (open) { setName(template.name); setDescription(template.description); } }, [open, template]);
  const m = useMutation({
    mutationFn: () => patch(`/prompts/${template.id}`, { name: name.trim(), description }),
    onSuccess: () => { toast.success("Template updated"); onSaved(); onClose(); },
  });
  return (
    <Modal open={open} onClose={onClose} title="Edit template details">
      <div className="space-y-3">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16 font-sans text-sm" /></Field>
        <p className="text-xs text-muted">Only the name and description change. Versions are not affected.</p>
        <ErrorBox error={m.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!name.trim()} loading={m.isPending} onClick={() => m.mutate()}>Save</Button>
        </div>
      </div>
    </Modal>
  );
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Tile } from "@/components/ui";
import { api, del, patch, post } from "@/lib/api";
import { ago } from "@/lib/format";

type Member = { id: string; workspace_id: string; user_id: string; role: string; created_at: string; user: { id: string; email: string; name: string } };

const ROLES: { value: string; label: string; description: string }[] = [
  { value: "viewer", label: "Viewer", description: "Read-only access to projects, experiments, traces and reports." },
  { value: "reviewer", label: "Reviewer", description: "Viewer, plus human review decisions and adding reviewed samples to draft datasets." },
  { value: "engineer", label: "Engineer", description: "Builds prompts, configurations, datasets and experiments; manages alert rules." },
  { value: "admin", label: "Admin", description: "Engineer, plus team, providers, audit logs, ending experiments and revealing blind reviews." },
  { value: "owner", label: "Owner", description: "Full control, including granting or changing the owner role. Cannot be removed." },
];
const TONE: Record<string, "neutral" | "info" | "accent" | "warn" | "good"> = { viewer: "neutral", reviewer: "info", engineer: "accent", admin: "warn", owner: "good" };

export default function TeamPage() {
  const { me } = useProject();
  const qc = useQueryClient();
  const isAdmin = can(me?.role, "admin");
  const isOwner = me?.role === "owner";
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const team = useQuery({ queryKey: ["team"], queryFn: () => api<Member[]>("/team") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["team"] });

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: string }) => patch(`/team/${id}`, { role }),
    onSuccess: () => { toast.success("Role updated"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/team/${id}`),
    onSuccess: () => { toast.success("Member removed"); setRemoving(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const roleOptions = ROLES.filter((r) => r.value !== "owner" || isOwner).map((r) => ({ value: r.value, label: r.label }));
  const members = [...(team.data ?? [])].sort((a, b) => ROLES.findIndex((r) => r.value === b.role) - ROLES.findIndex((r) => r.value === a.role)
    || a.user.name.localeCompare(b.user.name));

  return (
    <div>
      <PageHeader title="Team members"
        description="Everyone with access to this workspace and what they can do. Permissions are enforced by the API, not just hidden in the interface."
        actions={isAdmin && <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add member</Button>} />
      <ErrorBox error={team.error} />
      {team.isLoading ? <Spinner /> : !members.length ? <Empty title="No members found" /> : (
        <Table head={["Member", "Email", "Role", "Joined", ""]}>
          {members.map((m) => {
            const self = m.user_id === me?.user.id;
            const locked = !isAdmin || (m.role === "owner" && !isOwner);
            return (
              <tr key={m.id}>
                <Td><div className="flex items-center gap-2.5">
                  <span className="grid h-[30px] w-[30px] flex-none place-items-center rounded-full text-[12px] font-semibold text-white"
                    style={{ background: "linear-gradient(135deg, #8b7cf6, #34d3a8)" }} aria-hidden="true">
                    {initials(m.user.name)}</span>
                  <span className="font-medium">{m.user.name}</span>{self && <Badge tone="accent">you</Badge>}</div></Td>
                <Td className="text-[12.5px] text-muted">{m.user.email}</Td>
                <Td>
                  {locked ? <Badge tone={TONE[m.role]} dot>{m.role}</Badge> : (
                    <Select className="w-36" value={m.role} disabled={changeRole.isPending}
                      options={m.role === "owner" && !roleOptions.some((o) => o.value === "owner") ? [...roleOptions, { value: "owner", label: "Owner" }] : roleOptions}
                      onChange={(role) => {
                        if (role === m.role) return;
                        if (self && !window.confirm("Change your own role? You may lose access to this page.")) return;
                        changeRole.mutate({ id: m.id, role });
                      }} />
                  )}
                </Td>
                <Td className="whitespace-nowrap text-xs text-muted"><span title={new Date(m.created_at).toLocaleString()}>{ago(m.created_at)}</span></Td>
                <Td className="text-right">
                  {isAdmin && m.role !== "owner" && !self && (
                    <Button size="sm" variant="ghost" onClick={() => setRemoving(m)} title="Remove from workspace"><Trash2 className="h-3.5 w-3.5" /></Button>
                  )}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}

      <Card title="Roles" className="mt-4">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ROLES.map((r) => (
            <Tile key={r.value}>
              <dt><Badge tone={TONE[r.value]} dot>{r.label}</Badge></dt>
              <dd className="mt-1.5 text-[12.5px] text-muted">{r.description}</dd>
            </Tile>
          ))}
        </dl>
        {!isAdmin && <Callout tone="info" className="mt-3">Only admins can add members or change roles.</Callout>}
      </Card>

      {adding && <AddMember onClose={() => setAdding(false)} roleOptions={roleOptions} onSaved={refresh} />}
      <Modal open={!!removing} onClose={() => setRemoving(null)} title="Remove member">
        <p className="text-sm text-text-2">Remove <b>{removing?.user.name}</b> ({removing?.user.email}) from this workspace? They lose access immediately. Their past actions stay in the audit log.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>Remove</Button>
        </div>
      </Modal>
    </div>
  );
}

const initials = (name: string) => name.split(" ").filter(Boolean).map((s) => s[0]).join("").slice(0, 2).toUpperCase() || "?";

function AddMember({ onClose, roleOptions, onSaved }: { onClose: () => void; roleOptions: { value: string; label: string }[]; onSaved: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("engineer");
  const [password, setPassword] = useState("");
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const pwOk = !password || password.length >= 8;
  const add = useMutation({
    mutationFn: () => post("/team", { email: email.trim(), name: name.trim() || email.trim().split("@")[0], role, ...(password ? { password } : {}) }),
    onSuccess: () => { toast.success("Member added"); onSaved(); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Modal open onClose={onClose} title="Add member">
      <div className="space-y-3">
        <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Field>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></Field>
        <Field label="Role"><Select value={role} onChange={setRole} options={roleOptions} /></Field>
        <Field label="Initial password" hint="Required only when this email has no account yet. At least 8 characters; share it with them privately.">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        {!pwOk && <p className="text-xs text-bad">Password must be at least 8 characters.</p>}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => add.mutate()} disabled={!emailOk || !pwOk} loading={add.isPending}>Add member</Button>
        </div>
      </div>
    </Modal>
  );
}

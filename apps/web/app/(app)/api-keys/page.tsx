"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { GATEWAY_KEY_STORAGE, writeSession, type ApiKeyRow } from "@/components/deployments/types";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Card, Code, Empty, ErrorBox, Field, IconTile, Input, Modal, PageHeader, Spinner, Table, Td } from "@/components/ui";
import { api, del, post } from "@/lib/api";
import { ago, num } from "@/lib/format";

export default function ApiKeysPage() {
  const { project, me } = useProject();
  const qc = useQueryClient();
  const router = useRouter();
  const pid = project?.id;
  const isAdmin = can(me?.role, "admin");
  const isEngineer = can(me?.role, "engineer");
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ApiKeyRow | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyRow | null>(null);

  const keys = useQuery({ queryKey: ["api-keys", pid], enabled: !!pid, queryFn: () => api<ApiKeyRow[]>(`/projects/${pid}/api-keys`) });
  const create = useMutation({
    mutationFn: () => post<ApiKeyRow>(`/projects/${pid}/api-keys`, { name: name.trim() }),
    onSuccess: (k) => { setCreated(k); setCreateOpen(false); setName(""); qc.invalidateQueries({ queryKey: ["api-keys", pid] }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => del<ApiKeyRow>(`/api-keys/${id}`),
    onSuccess: () => { toast.success("Key revoked: requests with it now fail with HTTP 401"); setRevoking(null); qc.invalidateQueries({ queryKey: ["api-keys", pid] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!project) return <Empty title="No project selected">Select a project to manage its API keys.</Empty>;
  const active = (keys.data ?? []).filter((k) => !k.revoked);
  const revoked = (keys.data ?? []).filter((k) => k.revoked);

  return (
    <div>
      <PageHeader title="API keys"
        description={<>Project keys authenticate production calls to the AI Gateway for <span className="font-medium text-text">{project.name}</span>. A key is shown once when created; only a hash and a short prefix are stored.</>}
        actions={isAdmin ? <Button onClick={() => { create.reset(); setCreateOpen(true); }}><Plus className="h-4 w-4" /> Create key</Button> : undefined} />
      {!isAdmin && <Callout tone="info" className="mb-4">Only admins can create keys. Engineers can revoke a key, for example if it leaked.</Callout>}

      {keys.isLoading ? <Spinner /> : keys.error ? <ErrorBox error={keys.error} /> : !keys.data?.length ? (
        <Empty title="No API keys yet" action={isAdmin ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> Create the first key</Button> : undefined}>
          Create a key to call <span className="mono">POST /api/v1/execute</span> from your application.
        </Empty>
      ) : (
        <div className="space-y-4">
          <KeyTable rows={active} title="Active" canRevoke={isEngineer} onRevoke={setRevoking} />
          {revoked.length > 0 && <KeyTable rows={revoked} title="Revoked" canRevoke={false} onRevoke={() => {}} />}
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create API key">
        <div className="space-y-3">
          <Field label="Name" hint="Where the key is used, for example “support-backend production”.">
            <Input autoFocus value={name} maxLength={100} onChange={(x) => setName(x.target.value)} />
          </Field>
          <ErrorBox error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate()}>Create</Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!created} onClose={() => setCreated(null)} title="Copy your new API key">
        {created?.key && (
          <div className="space-y-3">
            <Callout tone="warn" title="Shown once">This is the only time the full key is shown. Store it in your secret manager now.</Callout>
            <Code className="select-all">{created.key}</Code>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(created.key!).then(() => toast.success("Copied"), () => toast.error("Copy failed"))}>
                <Copy className="h-4 w-4" /> Copy
              </Button>
              <Button variant="secondary" onClick={() => { writeSession(GATEWAY_KEY_STORAGE(project.id), created.key!); setCreated(null); router.push("/gateway"); }}>
                <Send className="h-4 w-4" /> Use in test console
              </Button>
              <Button onClick={() => setCreated(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!revoking} onClose={() => setRevoking(null)} title="Revoke API key">
        <p className="text-sm">Revoke <span className="font-medium">{revoking?.name}</span> (<span className="mono">{revoking?.prefix}…</span>)? Requests using it will fail with HTTP 401 immediately.</p>
        <Callout tone="bad" className="mt-3">This cannot be undone.</Callout>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRevoking(null)}>Cancel</Button>
          <Button variant="danger" loading={revoke.isPending} onClick={() => revoking && revoke.mutate(revoking.id)}>Revoke</Button>
        </div>
      </Modal>
    </div>
  );
}

function KeyTable({ rows, title, canRevoke, onRevoke }: { rows: ApiKeyRow[]; title: string; canRevoke: boolean; onRevoke: (k: ApiKeyRow) => void }) {
  return (
    <Card title={<span className="flex items-center gap-2">{title} <Badge className="mono">{rows.length}</Badge></span>}>
      {!rows.length ? <p className="text-sm text-muted">None.</p> : (
        <Table head={["Name", "Key", "Created", "Last used", "Requests", "Status", ""]} className="shadow-none">
          {rows.map((k) => (
            <tr key={k.id}>
              <Td><span className="flex items-center gap-2.5 font-medium"><IconTile icon={KeyRound} size="sm" tone={k.revoked ? "neutral" : "accent"} />{k.name}</span></Td>
              <Td className="mono text-xs">{k.prefix}…</Td>
              <Td className="text-xs whitespace-nowrap text-muted">{ago(k.created_at)}{k.created_by ? ` by ${k.created_by}` : ""}</Td>
              <Td className="text-xs whitespace-nowrap text-muted">{k.last_used_at ? ago(k.last_used_at) : "never"}</Td>
              <Td className="mono text-xs">{num(k.requests)}</Td>
              <Td>{k.revoked ? <Badge tone="bad" dot>revoked{k.revoked_by ? ` by ${k.revoked_by}` : ""}</Badge> : <Badge tone="good" dot>active</Badge>}</Td>
              <Td className="text-right">{canRevoke && !k.revoked && <Button size="sm" variant="ghost" onClick={() => onRevoke(k)}>Revoke</Button>}</Td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

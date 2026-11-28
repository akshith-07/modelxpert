"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, BellRing, ChevronLeft, ChevronRight, Pencil, Plus, Trash2, Webhook } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AlertRule, formatThreshold, MetricDef, RuleForm } from "@/components/alerts/rule-form";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Callout, Card, Chips, Empty, ErrorBox, IconTile, Modal, PageHeader, Spinner, StatusBadge, Table, Td, Textarea } from "@/components/ui";
import { api, del, patch, post } from "@/lib/api";
import { ago, num } from "@/lib/format";

type Meta = { metrics: MetricDef[]; scheduler: { running: boolean; interval_s: number; last_run_at: string | null; last_error: string | null } };
type AlertEvent = {
  id: string; rule_id: string; value: number; message: string; status: string; created_at: string; resolved_at: string | null;
  rule_name: string | null; metric_label: string | null; unit: string | null; threshold: number | null; comparator: string | null;
  history: { action: string; at: string; actor: string; details: Record<string, unknown> }[];
};
type EventList = { total: number; counts: Record<string, number>; items: AlertEvent[] };

const PAGE = 25;
const HISTORY_LABEL: Record<string, string> = {
  "alert.fire": "fired", "alert.webhook": "webhook", "alert_event.acknowledge": "acknowledged", "alert_event.resolve": "resolved",
};

export default function AlertsPage() {
  const { project, me } = useProject();
  const qc = useQueryClient();
  const canEdit = can(me?.role, "engineer");
  const [editing, setEditing] = useState<AlertRule | null | undefined>(undefined); // undefined = closed, null = new
  const [deleting, setDeleting] = useState<AlertRule | null>(null);
  const [resolving, setResolving] = useState<AlertEvent | null>(null);
  const [note, setNote] = useState("");
  const [evStatus, setEvStatus] = useState("active");
  const [offset, setOffset] = useState(0);

  const meta = useQuery({ queryKey: ["alert-metrics"], queryFn: () => api<Meta>("/alert-metrics"), refetchInterval: 30000 });
  const rules = useQuery({
    queryKey: ["alert-rules", project?.id], enabled: !!project,
    queryFn: () => api<AlertRule[]>(`/projects/${project!.id}/alert-rules`), refetchInterval: 30000,
  });
  const events = useQuery({
    queryKey: ["alert-events", project?.id, evStatus, offset], enabled: !!project,
    queryFn: () => api<EventList>(`/projects/${project!.id}/alert-events?${new URLSearchParams({
      ...(evStatus !== "all" ? { status: evStatus } : {}), offset: String(offset), limit: String(PAGE) })}`),
    refetchInterval: 30000, placeholderData: (prev) => prev,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["alert-rules", project?.id] });
    qc.invalidateQueries({ queryKey: ["alert-events", project?.id] });
  };

  const evaluate = useMutation({
    mutationFn: () => post<{ results: { fired?: boolean }[] }>(`/projects/${project!.id}/alerts/evaluate`),
    onSuccess: (r) => {
      const fired = r.results.filter((x) => x.fired).length;
      toast.success(fired ? `${fired} new alert${fired > 1 ? "s" : ""} opened` : `Evaluated ${r.results.length} enabled rule${r.results.length === 1 ? "" : "s"}; nothing new fired`);
      refresh(); meta.refetch();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (r: AlertRule) => patch(`/alert-rules/${r.id}`, { enabled: !r.enabled }),
    onSuccess: refresh, onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (r: AlertRule) => del(`/alert-rules/${r.id}`),
    onSuccess: () => { toast.success("Alert rule deleted"); setDeleting(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const ack = useMutation({
    mutationFn: (id: string) => post(`/alert-events/${id}/acknowledge`),
    onSuccess: () => { toast.success("Alert acknowledged"); refresh(); }, onError: (e: Error) => toast.error(e.message),
  });
  const resolve = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => post(`/alert-events/${id}/resolve`, { note }),
    onSuccess: () => { toast.success("Alert resolved"); setResolving(null); setNote(""); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!project) return <div><PageHeader title="Alerts" /><Empty title="No project selected">Select a project to manage its alerts.</Empty></div>;
  const sched = meta.data?.scheduler;
  const counts = events.data?.counts ?? {};
  const active = (counts.open ?? 0) + (counts.acknowledged ?? 0);

  return (
    <div>
      <PageHeader title="Alerts"
        description="Rules watch experiment and gateway traffic (playground runs are excluded) and Flagsmith event delivery. A rule never fires below its minimum request count, and only one alert stays open per rule."
        actions={canEdit && <>
          <Button variant="secondary" loading={evaluate.isPending} onClick={() => evaluate.mutate()}>Evaluate now</Button>
          <Button onClick={() => setEditing(null)} disabled={!meta.data}><Plus className="h-4 w-4" /> New rule</Button>
        </>} />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted">
        {sched ? <>
          <Badge tone={sched.running ? "good" : "warn"} dot>{sched.running ? "evaluator running" : "evaluator stopped"}</Badge>
          <span>every <span className="mono">{sched.interval_s}s</span> · last run {sched.last_run_at ? <span title={new Date(sched.last_run_at).toLocaleString()}>{ago(sched.last_run_at)}</span> : "not yet"}</span>
        </> : meta.isLoading ? <span>Checking evaluator…</span> : null}
      </div>
      {sched?.last_error && <Callout tone="bad" className="mb-4" title="Last evaluator run failed">last error: {sched.last_error}</Callout>}
      <ErrorBox error={meta.error || rules.error} />

      <Card title="Rules" className="mb-6" subtitle="Current values are computed live over each rule's window.">
        {rules.isLoading ? <Spinner /> : !rules.data?.length ? (
          <Empty title="No alert rules yet" action={canEdit && <Button onClick={() => setEditing(null)} disabled={!meta.data}><Plus className="h-4 w-4" /> Create a rule</Button>}>
            For example: alert when success rate drops below 90% over 60 minutes with at least 20 requests.
          </Empty>
        ) : (
          <>
          <Table className="-mx-5 w-auto max-w-none rounded-none border-x-0 border-b-0 bg-transparent shadow-none" head={["Rule", "Condition", "Window", "Current", "State", "Enabled", ""]}>
            {rules.data.map((r) => {
              const cur = r.current;
              const tone = r.active_event ? (r.active_event.status === "open" ? "bad" : "warn")
                : !cur || cur.error || cur.insufficient_data ? "neutral" : cur.breached ? "warn" : "good";
              return (
                <tr key={r.id}>
                  <Td><div className="flex items-center gap-2.5">
                    <IconTile icon={r.enabled ? BellRing : BellOff} tone={r.enabled ? tone : "neutral"} size="sm" />
                    <div className="min-w-0"><div className="font-medium">{r.name}</div>
                      <div className="mt-0.5 flex items-center gap-1 text-xs text-muted">{r.metric_label}
                        {r.webhook_url && <span title={r.webhook_url} className="inline-flex items-center gap-0.5"> · <Webhook className="h-3 w-3" /> webhook</span>}</div></div>
                  </div></Td>
                  <Td className="whitespace-nowrap mono text-xs">{r.comparator === "lt" ? "<" : ">"} {formatThreshold(r.unit, r.threshold)}</Td>
                  <Td className="whitespace-nowrap text-xs"><span className="mono">{r.window_minutes} min</span><div className="text-muted">min {num(r.min_requests)} req</div></Td>
                  <Td className="whitespace-nowrap text-xs">
                    {!cur ? "—" : cur.error ? <span className="text-bad">{cur.error}</span> : cur.value === null ? <span className="text-muted">no data yet</span> :
                      <span className="mono">{formatThreshold(r.unit, cur.value)}</span>}
                    {cur && !cur.error && <div className="text-muted">{num(cur.requests)} requests</div>}
                  </Td>
                  <Td>
                    {r.active_event ? <StatusBadge status={r.active_event.status} />
                      : !cur || cur.error ? <Badge>unknown</Badge>
                      : cur.insufficient_data ? <Badge tone="neutral">insufficient data</Badge>
                      : cur.breached ? <Badge tone="warn">breaching</Badge> : <Badge tone="good">ok</Badge>}
                  </Td>
                  <Td>
                    <input type="checkbox" className="accent-accent" aria-label="Enabled" checked={r.enabled} disabled={!canEdit || toggle.isPending}
                      onChange={() => toggle.mutate(r)} />
                  </Td>
                  <Td className="whitespace-nowrap text-right">
                    {canEdit && <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(r)} title="Edit"><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(r)} title="Delete"><Trash2 className="h-3.5 w-3.5" /></Button>
                    </>}
                  </Td>
                </tr>
              );
            })}
          </Table>
          {rules.data.some((r) => r.webhook_url) && (
            <Callout tone="info" icon={Webhook} className="mt-4" title="Webhooks">
              Rules with a webhook URL send a JSON POST to that https endpoint when they fire. Each delivery shows as delivered or failed in the alert&apos;s activity below. Private and local addresses are blocked.
            </Callout>
          )}
          </>
        )}
      </Card>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2"><BellRing className="h-4 w-4 text-muted" /><h2 className="text-[14.5px] font-semibold tracking-tight">Alert history</h2></div>
        <Chips label="Filter alerts by status" value={evStatus} onChange={(v) => { setEvStatus(v); setOffset(0); }} options={[
          { value: "active", label: "Active", count: active },
          { value: "resolved", label: "Resolved", count: counts.resolved ?? 0 },
          { value: "all", label: "All" },
        ]} />
      </div>
      <ErrorBox error={events.error} />
      {events.isLoading ? <Spinner /> : !events.data?.items.length ? (
        <Empty title={evStatus === "active" ? "No active alerts" : "No alerts yet"}>Alerts appear here when a rule crosses its threshold.</Empty>
      ) : (
        <>
          <Table head={["Fired", "Rule", "Value", "Message", "Status", "Activity", ""]}>
            {events.data.items.map((e) => (
              <tr key={e.id}>
                <Td className="whitespace-nowrap text-xs text-muted"><span title={new Date(e.created_at).toLocaleString()}>{ago(e.created_at)}</span></Td>
                <Td className="text-xs"><div className="font-medium">{e.rule_name ?? "deleted rule"}</div><div className="text-muted">{e.metric_label}</div></Td>
                <Td className="whitespace-nowrap mono text-xs">{formatThreshold(e.unit, e.value)}
                  {e.threshold != null && <div className="text-muted">{e.comparator === "lt" ? "<" : ">"} {formatThreshold(e.unit, e.threshold)}</div>}</Td>
                <Td className="min-w-64 text-xs">{e.message}</Td>
                <Td><StatusBadge status={e.status} /></Td>
                <Td className="text-xs">
                  <ul className="space-y-0.5">{e.history.map((h, i) => (
                    <li key={i} className="whitespace-nowrap"><span className="text-muted">{HISTORY_LABEL[h.action] ?? h.action}</span> · {h.actor} · {ago(h.at)}
                      {h.action === "alert.webhook" && <span className="ml-1 inline-block align-middle"><StatusBadge status={h.details.ok ? "delivered" : "failed"} /></span>}
                      {typeof h.details.note === "string" && h.details.note && <div className="text-muted">“{h.details.note}”</div>}
                    </li>))}</ul>
                </Td>
                <Td className="whitespace-nowrap text-right">
                  {canEdit && e.status === "open" && <Button size="sm" variant="secondary" loading={ack.isPending && ack.variables === e.id} onClick={() => ack.mutate(e.id)}>Acknowledge</Button>}
                  {canEdit && e.status !== "resolved" && <Button size="sm" variant="ghost" className="ml-1" onClick={() => { setNote(""); setResolving(e); }}>Resolve</Button>}
                </Td>
              </tr>
            ))}
          </Table>
          <div className="mt-3 flex items-center justify-between text-xs text-muted">
            <span>{num(offset + 1)}–{num(Math.min(offset + PAGE, events.data.total))} of {num(events.data.total)}</span>
            <div className="flex gap-1">
              <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}><ChevronLeft className="h-3.5 w-3.5" /></Button>
              <Button size="sm" variant="secondary" disabled={offset + PAGE >= events.data.total} onClick={() => setOffset(offset + PAGE)}><ChevronRight className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        </>
      )}

      {editing !== undefined && meta.data && (
        <RuleForm open key={editing?.id ?? "new"} onClose={() => setEditing(undefined)} projectId={project.id}
          metrics={meta.data.metrics} rule={editing} onSaved={refresh} />
      )}
      <Modal open={!!deleting} onClose={() => setDeleting(null)} title="Delete alert rule">
        <p className="text-sm text-text-2">Delete <b>{deleting?.name}</b>? This also deletes its {num(deleting?.event_count ?? 0)} alert event{deleting?.event_count === 1 ? "" : "s"}. The deletion is recorded in the audit log and cannot be undone.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => deleting && remove.mutate(deleting)}>Delete rule</Button>
        </div>
      </Modal>
      <Modal open={!!resolving} onClose={() => setResolving(null)} title="Resolve alert">
        <p className="mb-3 text-sm text-muted">{resolving?.message}</p>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done? (optional)" rows={3} className="font-sans" maxLength={2000} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setResolving(null)}>Cancel</Button>
          <Button loading={resolve.isPending} onClick={() => resolving && resolve.mutate({ id: resolving.id, note })}>Resolve</Button>
        </div>
      </Modal>
    </div>
  );
}

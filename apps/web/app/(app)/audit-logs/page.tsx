"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { can, useProject } from "@/components/project-context";
import { Badge, Button, Chips, Code, Empty, ErrorBox, Input, PageHeader, Select, Spinner, Table, Td } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, num } from "@/lib/format";

type Log = { id: string; workspace_id: string; actor_id: string | null; actor_name: string | null; action: string; entity_type: string;
  entity_id: string | null; details: Record<string, unknown>; created_at: string };

const FETCH_LIMIT = 1000;
const PAGE = 50;
const PERIODS = [
  { value: "", label: "Any time" }, { value: "1", label: "Last 24 hours" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" },
];

const actionTone = (a: string): "bad" | "good" | "warn" | "info" | "neutral" =>
  /delete|remove|cancel|reject|kill|rollback|revoke/.test(a) ? "bad"
    : /approve|launch|publish|complete|resolve|create|add/.test(a) ? "good"
    : /fire|acknowledge|pause|role/.test(a) ? "warn" : /update|decide|evaluate/.test(a) ? "info" : "neutral";

export default function AuditLogsPage() {
  const { me } = useProject();
  const isAdmin = can(me?.role, "admin");
  const [q, setQ] = useState("");
  const [action, setAction] = useState("");
  const [entity, setEntity] = useState("");
  const [actor, setActor] = useState("");
  const [period, setPeriod] = useState("");
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);

  const logs = useQuery({
    queryKey: ["audit-logs"], enabled: isAdmin,
    queryFn: () => api<Log[]>(`/audit-logs?limit=${FETCH_LIMIT}`), refetchInterval: 30000,
  });
  const all = useMemo(() => logs.data ?? [], [logs.data]);
  const opts = useMemo(() => {
    const uniq = (xs: string[]) => [...new Set(xs)].sort().map((v) => ({ value: v, label: v }));
    return {
      actions: uniq(all.map((l) => l.action)),
      entities: uniq(all.map((l) => l.entity_type)),
      actors: uniq(all.map((l) => l.actor_name ?? "system")),
    };
  }, [all]);

  const filtered = useMemo(() => {
    const since = period ? Date.now() - Number(period) * 86400_000 : 0;
    const needle = q.trim().toLowerCase();
    return all.filter((l) => (!action || l.action === action) && (!entity || l.entity_type === entity)
      && (!actor || (l.actor_name ?? "system") === actor) && (!since || new Date(l.created_at).getTime() >= since)
      && (!needle || `${l.action} ${l.entity_type} ${l.entity_id ?? ""} ${l.actor_name ?? "system"} ${JSON.stringify(l.details)}`.toLowerCase().includes(needle)));
  }, [all, q, action, entity, actor, period]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const shown = filtered.slice(cur * PAGE, cur * PAGE + PAGE);
  const reset = (fn: (v: string) => void) => (v: string) => { fn(v); setPage(0); };

  const download = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  if (me && !isAdmin) {
    return <div><PageHeader title="Audit logs" /><Empty title="Admins only">The audit log is visible to workspace admins and owners. Ask an admin if you need a record of a change.</Empty></div>;
  }

  return (
    <div>
      <PageHeader title="Audit logs"
        description="Every state change in the workspace: who did what, to which entity, and when. System actions (such as alerts firing) are attributed to “system”."
        actions={<Button variant="secondary" onClick={download} disabled={!filtered.length}><Download className="h-4 w-4" /> Export JSON</Button>} />
      <div className="mb-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Chips label="Time period" value={period} onChange={reset(setPeriod)} options={PERIODS} />
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
            <Input className="pl-8" placeholder="Search ids, details…" aria-label="Search audit entries" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <Select value={action} onChange={reset(setAction)} placeholder="Any action" options={opts.actions} />
          <Select value={entity} onChange={reset(setEntity)} placeholder="Any entity" options={opts.entities} />
          <Select value={actor} onChange={reset(setActor)} placeholder="Anyone" options={opts.actors} />
        </div>
      </div>
      <ErrorBox error={logs.error} />
      {logs.isLoading || !me ? <Spinner /> : !filtered.length ? (
        <Empty title={all.length ? "No entries match these filters" : "No audit entries yet"} />
      ) : (
        <>
          <Table head={["When", "Actor", "Action", "Entity", "Details"]}>
            {shown.map((l) => {
              const keys = Object.keys(l.details ?? {});
              return (
                <tr key={l.id} className="align-top">
                  <Td className="whitespace-nowrap text-xs text-muted"><span title={new Date(l.created_at).toLocaleString()}>{ago(l.created_at)}</span></Td>
                  <Td className="whitespace-nowrap text-xs">{l.actor_name ?? <span className="text-muted">system</span>}</Td>
                  <Td><Badge tone={actionTone(l.action)} className="mono">{l.action}</Badge></Td>
                  <Td className="text-xs"><div>{l.entity_type}</div>{l.entity_id && <div className="mono text-[11.5px] text-muted break-all">{l.entity_id}</div>}</Td>
                  <Td className="text-xs">
                    {!keys.length ? <span className="text-muted">—</span> : openId === l.id ? (
                      <div><Code className="max-w-xl">{JSON.stringify(l.details, null, 2)}</Code>
                        <button className="mt-1.5 text-muted hover:text-text" onClick={() => setOpenId(null)}>Hide</button></div>
                    ) : (
                      <button className="max-w-md text-left text-muted hover:text-text" onClick={() => setOpenId(l.id)} title="Show full details">
                        <span className="mono line-clamp-1 text-[11.5px]">{keys.slice(0, 4).map((k) => `${k}: ${short(l.details[k])}`).join(" · ")}</span>
                      </button>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{num(filtered.length)} of {num(all.length)} entries{all.length >= FETCH_LIMIT && ` (latest ${num(FETCH_LIMIT)} loaded)`}</span>
            <div className="flex items-center gap-2">
              <span>Page {cur + 1} / {pages}</span>
              <Button size="sm" variant="secondary" disabled={cur === 0} onClick={() => setPage(cur - 1)}><ChevronLeft className="h-3.5 w-3.5" /></Button>
              <Button size="sm" variant="secondary" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}><ChevronRight className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function short(v: unknown): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s && s.length > 40 ? `${s.slice(0, 40)}…` : s ?? "—";
}

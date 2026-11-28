"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Copy, KeyRound, Send } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { GATEWAY_KEY_STORAGE, ROUTING_TONE, readSession, writeSession, type DeploymentView, type GatewayCallRow, type GatewayEventRow } from "@/components/deployments/types";
import { ModeBadge } from "@/components/deployments/parts";
import { useProject } from "@/components/project-context";
import { TraceDrawer } from "@/components/trace-drawer";
import { Badge, Button, Card, Code, Empty, ErrorBox, Field, Input, LinkButton, PageHeader, SectionLabel, Segmented, Spinner, StatusBadge, Table, Tabs, Td, Textarea } from "@/components/ui";
import { api } from "@/lib/api";
import { ago, ms, usd } from "@/lib/format";

type ConsoleResult = { status: number; body: any; ms: number };

/** Gateway calls use the project API key, not the session cookie, so they go through plain fetch. */
async function gatewayFetch(path: string, key: string, body: unknown, extra: Record<string, string> = {}): Promise<ConsoleResult> {
  const t0 = performance.now();
  const res = await fetch(`/api/v1/${path}`, {
    method: "POST", credentials: "omit",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...extra },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  return { status: res.status, body: parsed, ms: Math.round(performance.now() - t0) };
}

function copy(text: string) {
  navigator.clipboard?.writeText(text).then(() => toast.success("Copied"), () => toast.error("Copy failed"));
}

export default function GatewayPage() {
  const { project } = useProject();
  const [trace, setTrace] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const pid = project?.id;
  const view = useQuery({ queryKey: ["deployment", pid], enabled: !!pid, queryFn: () => api<DeploymentView>(`/projects/${pid}/deployment`) });
  const calls = useQuery({
    queryKey: ["gateway-calls", pid], enabled: !!pid, refetchInterval: 10000,
    queryFn: () => api<GatewayCallRow[]>(`/projects/${pid}/gateway/calls?limit=50`),
  });
  const events = useQuery({
    queryKey: ["gateway-events", pid], enabled: !!pid, refetchInterval: 10000,
    queryFn: () => api<GatewayEventRow[]>(`/projects/${pid}/gateway/events?limit=50`),
  });
  const [tab, setTab] = useState("requests");

  if (!project) return <Empty title="No project selected">Select a project to see its gateway.</Empty>;
  const base = origin ? `${origin}/api/v1` : "/api/v1";

  return (
    <div>
      <PageHeader title="AI Gateway"
        description="One endpoint for production traffic. Each request is routed by Flagsmith (kill switch, live experiment, rollout, overrides), runs exactly one model call with an immutable configuration, and is recorded as a trace."
        actions={<LinkButton href="/api-keys" variant="secondary"><KeyRound className="h-4 w-4" /> API keys</LinkButton>} />

      <section className="mb-4 rounded-[20px] border p-6 shadow-card"
        style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--panel)), var(--panel) 55%)" }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <SectionLabel className="mb-1">Current routing</SectionLabel>
            <p className="text-[12.5px] text-muted">What the gateway serves for this project right now.</p>
          </div>
          <LinkButton href="/deployments" variant="secondary" className="h-[30px] px-2.5 text-[12.5px]">Open Deployment Center <ArrowRight className="h-3.5 w-3.5" /></LinkButton>
        </div>
        {view.isLoading ? <Spinner /> : view.error ? <div className="mt-3"><ErrorBox error={view.error} /></div> : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <ModeBadge mode={view.data!.effective.mode} />
              <span className="text-[13.5px] text-text-2">{view.data!.effective.summary}</span>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-muted">
              <span>Stable <b className="font-medium text-text-2">{view.data!.stable?.name ?? "none"}</b></span>
              <span>Candidate <b className="font-medium text-text-2">{view.data!.candidate?.name ?? "none"}</b></span>
              <span className="min-w-0">Endpoint <b className="mono font-medium break-all text-text-2">POST {base}/execute</b></span>
            </div>
          </>
        )}
      </section>

      <div className="mb-4 grid gap-4 xl:grid-cols-5">
        <div className="min-w-0 xl:col-span-3"><Docs base={base} slug={project.slug} /></div>
        <div className="min-w-0 xl:col-span-2">
          <Console projectId={project.id} onTrace={setTrace} onDone={() => { calls.refetch(); events.refetch(); }} />
        </div>
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[{ value: "requests", label: "Recent requests" }, { value: "events", label: "Outcome events" }]} />
      {tab === "requests" && (calls.isLoading ? <Spinner /> : calls.error ? <ErrorBox error={calls.error} /> : !calls.data?.length ? (
        <Empty title="No gateway requests yet">Create an API key and send a request with the test console or from your application.</Empty>
      ) : (
        <Table head={["Request", "When", "Identity", "Routing", "Configuration", "Status", "Latency", "Cost", "Events", "Key"]}>
          {calls.data.map((c) => (
            <tr key={c.request_id} className="cursor-pointer" onClick={() => setTrace(c.request_id)}>
              <Td className="mono max-w-36 truncate text-xs text-accent">{c.request_id}</Td>
              <Td className="whitespace-nowrap text-xs text-muted">{ago(c.created_at)}</Td>
              <Td className="mono max-w-40 truncate text-xs">{c.identity}</Td>
              <Td>
                <div className="flex flex-wrap items-center gap-1">
                  <Badge tone={ROUTING_TONE[c.routing ?? ""] ?? "neutral"} dot>{(c.routing ?? "—").replaceAll("_", " ")}</Badge>
                  {c.variant && <Badge className="mono">{c.variant}</Badge>}
                  {c.routing_details?.drift && <Badge tone="warn">drift</Badge>}
                </div>
              </Td>
              <Td className="text-xs"><span className="font-medium">{c.configuration_name ?? c.configuration_id}</span><div className="mono text-[11px] text-muted">{c.model}</div></Td>
              <Td><StatusBadge status={c.status} /></Td>
              <Td className="mono text-xs">{ms(c.latency_ms)}</Td>
              <Td className="mono text-xs">{usd(c.cost_usd, 6)}</Td>
              <Td><StatusBadge status={c.events_status === "none" ? null : c.events_status} /></Td>
              <Td className="text-xs whitespace-nowrap text-muted">{c.api_key ? <>{c.api_key.name} <span className="mono">{c.api_key.prefix}…</span></> : "—"}</Td>
            </tr>
          ))}
        </Table>
      ))}
      {tab === "events" && (events.isLoading ? <Spinner /> : events.error ? <ErrorBox error={events.error} /> : !events.data?.length ? (
        <Empty title="No outcome events yet">Report business outcomes with POST /api/v1/events using the request_id returned by execute.</Empty>
      ) : (
        <Table head={["When", "Event", "Flagsmith event", "Value", "Identity", "Forwarded", "Request"]}>
          {events.data.map((e) => (
            <tr key={e.id}>
              <Td className="whitespace-nowrap text-xs text-muted">{ago(e.created_at)}</Td>
              <Td className="mono text-xs">{e.event}</Td>
              <Td className="mono text-xs">{e.flagsmith_event}</Td>
              <Td className="mono text-xs">{e.value ?? "—"}</Td>
              <Td className="mono max-w-40 truncate text-xs">{e.identity}</Td>
              <Td>{e.forwarded ? <Badge tone="good">to Flagsmith</Badge> : <span className="text-xs text-muted" title={e.note ?? ""}>stored only</span>}</Td>
              <Td><button className="mono text-xs text-accent hover:underline" onClick={() => setTrace(e.trace_id)}>{e.trace_id}</button></Td>
            </tr>
          ))}
        </Table>
      ))}
      <TraceDrawer id={trace} onClose={() => setTrace(null)} />
    </div>
  );
}

function Docs({ base, slug }: { base: string; slug: string }) {
  const [lang, setLang] = useState("curl");
  const curl = `curl -X POST ${base}/execute \\
  -H "Authorization: Bearer $MODELXPERT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: ticket-48213" \\
  -d '{
    "identity": "customer-1042",
    "input": "I was charged twice for my subscription this month.",
    "metadata": {"channel": "email"},
    "traits": {"plan": "enterprise"}
  }'

# report an outcome for that request later
curl -X POST ${base}/events \\
  -H "Authorization: Bearer $MODELXPERT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"request_id": "<request_id from execute>", "event": "ticket_resolved", "value": 1}'`;
  const python = `import os, httpx

BASE = "${base}"
HEADERS = {"Authorization": f"Bearer {os.environ['MODELXPERT_API_KEY']}"}

r = httpx.post(f"{BASE}/execute", headers={**HEADERS, "Idempotency-Key": "ticket-48213"}, json={
    "identity": "customer-1042",
    "input": "I was charged twice for my subscription this month.",
    "metadata": {"channel": "email"},
}, timeout=120)
r.raise_for_status()
result = r.json()
print(result["output"], result["routing"]["decision"], result["usage"])

httpx.post(f"{BASE}/events", headers=HEADERS, json={
    "request_id": result["request_id"], "event": "ticket_resolved", "value": 1,
})`;
  const response = `{
  "request_id": "trc_…",
  "status": "passed | failed | unknown | error",
  "configuration_id": "cfg_…",
  "model": "provider model id",
  "output": "…",
  "usage": {"input_tokens": "int | null", "output_tokens": "int | null",
            "estimated_cost_usd": "number | null (null = unknown)", "latency_ms": "int | null"},
  "routing": {"decision": "deployment | experiment | override | segment | kill_switch | last_known_good",
              "variant": "stable | candidate | <experiment variant>", "reason": "…", "notes": []},
  "idempotent_replay": "true when served from a previous request with the same Idempotency-Key"
}`;
  const code = lang === "curl" ? curl : lang === "python" ? python : response;
  return (
    <Card title="Endpoint" subtitle={<span className="mono break-all">{base}/execute · {base}/events</span>}
      actions={<>
        <Segmented label="Code example" size="sm" value={lang} onChange={setLang}
          options={[{ value: "curl", label: "curl" }, { value: "python", label: "Python" }, { value: "response", label: "Response" }]} />
        <Button size="sm" variant="ghost" onClick={() => copy(code)}><Copy className="h-3.5 w-3.5" /> Copy</Button>
      </>}>
      <Code className="max-h-96 overflow-y-auto">{code}</Code>
      <div className="mt-4 grid gap-3 text-xs md:grid-cols-2">
        <div className="rounded-[12px] border bg-panel-2 p-3.5">
          <SectionLabel>Routing order</SectionLabel>
          <ol className="list-decimal space-y-0.5 pl-4 text-muted">
            <li>Project disabled in Flagsmith: HTTP 503, no model call.</li>
            <li>Kill switch on: stable configuration.</li>
            <li>Linked live experiment: Flagsmith decides enrollment and variant; exposure and outcome events are sent.</li>
            <li>Routing flag for the identity: stable, candidate, identity override or segment.</li>
            <li>Flagsmith unreachable: stable configuration, recorded as <span className="mono">last_known_good</span>. No experiment assignment is invented.</li>
          </ol>
        </div>
        <div className="rounded-[12px] border bg-panel-2 p-3.5">
          <SectionLabel>Request rules</SectionLabel>
          <ul className="list-disc space-y-0.5 pl-4 text-muted">
            <li><span className="mono">identity</span> is required: Flagsmith assigns consistently per identity.</li>
            <li><span className="mono">Idempotency-Key</span> returns the stored result for repeats; reuse with a different body is HTTP 409. Failed requests are not cached.</li>
            <li>Unknown cost is returned as <span className="mono">null</span>, never 0.</li>
            <li>Events: lowercase names. <span className="mono">success</span>, <span className="mono">quality</span> (0 to 1) and <span className="mono">error</span> map to experiment metrics; other names become <span className="mono">mx_{slug}_&lt;event&gt;</span>. <span className="mono">latency_ms</span> and <span className="mono">cost_usd</span> are measured by the gateway.</li>
          </ul>
        </div>
      </div>
    </Card>
  );
}

function Console({ projectId, onTrace, onDone }: { projectId: string; onTrace: (id: string) => void; onDone: () => void }) {
  const storageKey = GATEWAY_KEY_STORAGE(projectId);
  const [key, setKey] = useState("");
  const [identity, setIdentity] = useState("console-tester");
  const [input, setInput] = useState("");
  const [metadata, setMetadata] = useState("{}");
  const [traits, setTraits] = useState("{}");
  const [idem, setIdem] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConsoleResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [eventName, setEventName] = useState("thumbs_up");
  const [eventValue, setEventValue] = useState("");
  const [eventResult, setEventResult] = useState<ConsoleResult | null>(null);
  useEffect(() => setKey(readSession(storageKey)), [storageKey]);

  const parsed = useMemo(() => {
    try { return { metadata: JSON.parse(metadata || "{}"), traits: JSON.parse(traits || "{}"), error: null as string | null }; }
    catch { return { metadata: null, traits: null, error: "Metadata and traits must be valid JSON objects." }; }
  }, [metadata, traits]);

  const send = async () => {
    setBusy(true); setError(null); setEventResult(null);
    try {
      writeSession(storageKey, key.trim());
      const r = await gatewayFetch("execute", key.trim(), { identity, input, metadata: parsed.metadata, traits: parsed.traits },
        idem.trim() ? { "Idempotency-Key": idem.trim() } : {});
      setResult(r);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const sendEvent = async () => {
    if (!result?.body?.request_id) return;
    const body: Record<string, unknown> = { request_id: result.body.request_id, event: eventName.trim() };
    if (eventValue.trim()) body.value = Number(eventValue);
    try {
      setEventResult(await gatewayFetch("events", key.trim(), body));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const ok = result && result.status < 300;
  return (
    <Card title="Test console" subtitle="Sends a real production request: one model call, routed by Flagsmith, recorded as a gateway trace.">
      <div className="space-y-3">
        <Field label="API key" hint={<>Paste a project key (shown once when created on <Link className="text-accent" href="/api-keys">API keys</Link>). Kept only in this browser tab.</>}>
          <Input type="password" autoComplete="off" placeholder="mx_…" value={key} onChange={(x) => setKey(x.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Identity"><Input value={identity} onChange={(x) => setIdentity(x.target.value)} /></Field>
          <Field label="Idempotency-Key (optional)"><Input value={idem} onChange={(x) => setIdem(x.target.value)} /></Field>
        </div>
        <Field label="Input"><Textarea value={input} onChange={(x) => setInput(x.target.value)} placeholder="Text to send to the model" className="font-sans text-sm" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Metadata (JSON)"><Textarea value={metadata} onChange={(x) => setMetadata(x.target.value)} className="min-h-16" /></Field>
          <Field label="Traits (JSON)"><Textarea value={traits} onChange={(x) => setTraits(x.target.value)} className="min-h-16" /></Field>
        </div>
        {parsed.error && <p className="text-xs text-bad">{parsed.error}</p>}
        <div className="flex justify-end">
          <Button loading={busy} disabled={!key.trim() || !identity.trim() || !input.trim() || !!parsed.error} onClick={send}><Send className="h-4 w-4" /> Send request</Button>
        </div>
        {error && <ErrorBox error={{ message: error }} />}
        {result && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone={ok ? "good" : "bad"}>HTTP {result.status}</Badge>
              <span className="text-muted">{result.ms} ms round trip</span>
              {result.body?.routing?.decision && <Badge tone={ROUTING_TONE[result.body.routing.decision] ?? "neutral"}>{result.body.routing.decision.replaceAll("_", " ")}</Badge>}
              {result.body?.idempotent_replay && <Badge tone="info">replay</Badge>}
              {result.body?.request_id && <button className="mono text-accent hover:underline" onClick={() => onTrace(result.body.request_id)}>{result.body.request_id}</button>}
            </div>
            {ok && result.body?.usage && (
              <div className="grid grid-cols-2 gap-2">
                {[
                  ["Model", result.body.model ?? "—"],
                  ["Latency", ms(result.body.usage.latency_ms)],
                  ["Tokens", `${result.body.usage.input_tokens ?? "—"} / ${result.body.usage.output_tokens ?? "—"}`],
                  ["Cost", usd(result.body.usage.estimated_cost_usd, 6)],
                ].map(([k, val]) => (
                  <div key={k} className="min-w-0 rounded-[10px] border bg-panel-2 px-3 py-2">
                    <small className="block text-[11.5px] text-muted">{k}</small>
                    <b className="mono block truncate text-[13px] font-medium" title={String(val)}>{val}</b>
                  </div>
                ))}
              </div>
            )}
            <Code className="max-h-72 overflow-y-auto">{JSON.stringify(result.body, null, 2)}</Code>
            {result.body?.request_id && (
              <div className="rounded-[12px] border bg-panel-2 p-3.5">
                <SectionLabel>Report an outcome for this request</SectionLabel>
                <div className="flex flex-wrap gap-2">
                  <Input className="w-40" value={eventName} onChange={(x) => setEventName(x.target.value)} aria-label="Event name" />
                  <Input className="w-24" placeholder="value" value={eventValue} onChange={(x) => setEventValue(x.target.value)} aria-label="Event value" />
                  <Button size="sm" variant="secondary" disabled={!eventName.trim()} onClick={sendEvent}>Send event</Button>
                </div>
                {eventResult && <Code className="mt-2">{`HTTP ${eventResult.status}\n${JSON.stringify(eventResult.body, null, 2)}`}</Code>}
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

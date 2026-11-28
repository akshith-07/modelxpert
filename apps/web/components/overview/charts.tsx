"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ms, num, pct } from "@/lib/format";

export type DayPoint = {
  date: string; requests: number; successful: number; failed: number; errors: number; unknown: number;
  success_rate: number | null; error_rate: number | null; spend_usd: number | null; cost_unknown_count: number;
  latency_avg_ms: number | null;
};

const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

const axis = { stroke: "var(--muted)", fontSize: 11, tickLine: false, axisLine: false } as const;

type TipProps = { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }> };

function Tip({ active, payload, rows }: TipProps & { rows: (p: DayPoint) => [string, string, string?][] }) {
  const p = payload?.[0]?.payload as DayPoint | undefined;
  if (!active || !p) return null;
  return (
    <div className="min-w-40 rounded-[10px] bg-bg-elev px-3 py-2 text-xs shadow-pop">
      <div className="mb-1 font-medium">{dayLabel(p.date)} (UTC)</div>
      {rows(p).map(([k, v, color]) => (
        <div key={k} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-muted">
            {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} />}{k}
          </span>
          <span className="tabular mono text-text">{v}</span>
        </div>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: i.color }} />{i.label}
        </span>
      ))}
    </div>
  );
}

export const REQUESTS_COLOR = "var(--accent)";
export const SUCCESS_COLOR = "var(--good)";
export const ERROR_COLOR = "var(--bad)";

export function RequestsChart({ data }: { data: DayPoint[] }) {
  return (
    <div className="h-64 w-full" role="img" aria-label="Requests and successful requests per day">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <defs>
            <linearGradient id="ov-req" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={REQUESTS_COLOR} stopOpacity={0.25} />
              <stop offset="100%" stopColor={REQUESTS_COLOR} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="ov-ok" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={SUCCESS_COLOR} stopOpacity={0.2} />
              <stop offset="100%" stopColor={SUCCESS_COLOR} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
          <XAxis dataKey="date" tickFormatter={dayLabel} {...axis} minTickGap={16} />
          <YAxis allowDecimals={false} {...axis} width={44} />
          <Tooltip cursor={{ stroke: "var(--muted)", strokeDasharray: "3 3" }}
            content={(p: TipProps) => <Tip {...p} rows={(d) => [
              ["Requests", num(d.requests), REQUESTS_COLOR],
              ["Successful", num(d.successful), SUCCESS_COLOR],
              ["Failed", num(d.failed)],
              ["Errors", num(d.errors)],
              ["Not evaluated", num(d.unknown)],
              ["Task success", pct(d.success_rate)],
              ["Avg latency", ms(d.latency_avg_ms)],
            ]} />} />
          <Area type="monotone" dataKey="requests" name="Requests" stroke={REQUESTS_COLOR} strokeWidth={2} fill="url(#ov-req)"
            dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--panel)" }} isAnimationActive={false} />
          <Area type="monotone" dataKey="successful" name="Successful" stroke={SUCCESS_COLOR} strokeWidth={2} fill="url(#ov-ok)"
            dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--panel)" }} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ErrorChart({ data }: { data: DayPoint[] }) {
  return (
    <div className="h-48 w-full" role="img" aria-label="Errored requests per day">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
          <XAxis dataKey="date" tickFormatter={dayLabel} {...axis} minTickGap={16} />
          <YAxis allowDecimals={false} {...axis} width={44} />
          <Tooltip cursor={{ fill: "var(--panel-2)" }}
            content={(p: TipProps) => <Tip {...p} rows={(d) => [
              ["Errors", num(d.errors), ERROR_COLOR],
              ["Requests", num(d.requests)],
              ["Error rate", pct(d.error_rate)],
            ]} />} />
          <Bar dataKey="errors" name="Errors" fill={ERROR_COLOR} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

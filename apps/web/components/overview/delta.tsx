"use client";

import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from "lucide-react";
import { ReactNode } from "react";
import { cn } from "@/components/ui";

type DeltaKind = "relative" | "points";
type Better = "up" | "down" | "neutral";

/**
 * Change versus the previous period.
 * kind "relative": 0.25 means +25%. kind "points": an absolute change of a rate, 0.03 means +3.0 pp.
 * better "up" | "down" decides the colour; "neutral" never colours (e.g. request volume).
 * Returns null when there is nothing to compare.
 */
export function deltaInfo(value: number | null | undefined, kind: DeltaKind = "relative", better: Better = "neutral"):
  { text: string; tone: "good" | "bad" | "neutral"; icon: LucideIcon } | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const flat = Math.abs(value) < (kind === "points" ? 0.0005 : 0.005);
  const up = value > 0;
  const text = flat ? "no change" : kind === "points"
    ? `${up ? "+" : ""}${(value * 100).toFixed(1)} pp`
    : `${up ? "+" : ""}${(value * 100).toFixed(Math.abs(value) >= 10 ? 0 : 1)}%`;
  const good = better === "neutral" || flat ? null : (better === "up") === up;
  return { text, tone: good === null ? "neutral" : good ? "good" : "bad", icon: flat ? Minus : up ? ArrowUpRight : ArrowDownRight };
}

/** Tone for KpiCard's deltaTone, from the same rule as Delta. */
export const deltaTone = (value: number | null | undefined, kind: DeltaKind = "relative", better: Better = "neutral") =>
  deltaInfo(value, kind, better)?.tone ?? "neutral";

/** Delta content for KpiCard: inherits its colour from deltaTone. */
export function KpiDelta({ value, kind = "relative", better = "neutral", empty = "no previous data", suffix }: {
  value: number | null | undefined; kind?: DeltaKind; better?: Better; empty?: string; suffix?: ReactNode;
}) {
  const d = deltaInfo(value, kind, better);
  if (!d) return <span>{empty}</span>;
  const Icon = d.icon;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span className="tabular inline-flex items-center gap-0.5"><Icon className="h-3.5 w-3.5" />{d.text}</span>
      {suffix && <span className="font-normal text-muted">{suffix}</span>}
    </span>
  );
}

/** Standalone coloured delta. */
export function Delta({ value, kind = "relative", better = "neutral", empty = "no previous data" }: {
  value: number | null | undefined; kind?: DeltaKind; better?: Better; empty?: string;
}) {
  const d = deltaInfo(value, kind, better);
  if (!d) return <span className="text-xs text-muted">{empty}</span>;
  const Icon = d.icon;
  return (
    <span className={cn("tabular inline-flex items-center gap-0.5 text-xs font-medium",
      d.tone === "neutral" ? "text-muted" : d.tone === "good" ? "text-good" : "text-bad")}>
      <Icon className="h-3.5 w-3.5" />{d.text}
    </span>
  );
}

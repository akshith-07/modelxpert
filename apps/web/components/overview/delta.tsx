"use client";

import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { cn } from "@/components/ui";

/**
 * Change versus the previous period.
 * kind "relative": 0.25 means +25%. kind "points": an absolute change of a rate, 0.03 means +3.0 pp.
 * better "up" | "down" decides the colour; "neutral" never colours (e.g. request volume).
 */
export function Delta({ value, kind = "relative", better = "neutral", empty = "no previous data" }: {
  value: number | null | undefined; kind?: "relative" | "points"; better?: "up" | "down" | "neutral"; empty?: string;
}) {
  if (value === null || value === undefined || Number.isNaN(value)) return <span className="text-xs text-muted">{empty}</span>;
  const flat = Math.abs(value) < (kind === "points" ? 0.0005 : 0.005);
  const up = value > 0;
  const text = kind === "points"
    ? `${up ? "+" : ""}${(value * 100).toFixed(1)} pp`
    : `${up ? "+" : ""}${(value * 100).toFixed(Math.abs(value) >= 10 ? 0 : 1)}%`;
  const good = better === "neutral" || flat ? null : (better === "up") === up;
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium",
      good === null ? "text-muted" : good ? "text-good" : "text-bad")}>
      <Icon className="h-3.5 w-3.5" />{flat ? "no change" : text}
    </span>
  );
}

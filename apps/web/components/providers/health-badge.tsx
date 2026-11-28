"use client";

import { Badge } from "@/components/ui";
import type { Health } from "./types";

const map: Record<Health["status"], { tone: "good" | "warn" | "bad" | "neutral" | "info"; label: string }> = {
  healthy: { tone: "good", label: "Healthy" },
  degraded: { tone: "warn", label: "Degraded" },
  failing: { tone: "bad", label: "Failing" },
  idle: { tone: "neutral", label: "Idle" },
  untested: { tone: "warn", label: "Untested" },
  disabled: { tone: "neutral", label: "Disabled" },
};

export function HealthBadge({ health }: { health: Health | undefined }) {
  if (!health) return <Badge>health —</Badge>;
  const m = map[health.status] ?? map.untested;
  return (
    <span title={health.reason}>
      <Badge tone={m.tone} dot>{m.label}</Badge>
    </span>
  );
}

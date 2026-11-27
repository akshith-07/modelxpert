"use client";

import { Activity, AlertTriangle, CircleOff, HelpCircle, Moon, XCircle } from "lucide-react";
import { Badge } from "@/components/ui";
import type { Health } from "./types";

const map: Record<Health["status"], { tone: "good" | "warn" | "bad" | "neutral" | "info"; label: string; Icon: typeof Activity }> = {
  healthy: { tone: "good", label: "Healthy", Icon: Activity },
  degraded: { tone: "warn", label: "Degraded", Icon: AlertTriangle },
  failing: { tone: "bad", label: "Failing", Icon: XCircle },
  idle: { tone: "neutral", label: "Idle", Icon: Moon },
  untested: { tone: "warn", label: "Untested", Icon: HelpCircle },
  disabled: { tone: "neutral", label: "Disabled", Icon: CircleOff },
};

export function HealthBadge({ health }: { health: Health | undefined }) {
  if (!health) return <Badge>health —</Badge>;
  const m = map[health.status] ?? map.untested;
  return (
    <span title={health.reason}>
      <Badge tone={m.tone}><m.Icon className="h-3 w-3" />{m.label}</Badge>
    </span>
  );
}

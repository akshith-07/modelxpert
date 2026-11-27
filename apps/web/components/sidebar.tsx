"use client";

import {
  Activity, AlertTriangle, BarChart3, Bell, Blocks, Boxes, ClipboardCheck, Database, FlaskConical, GitCompare, KeyRound,
  LayoutDashboard, LogOut, Plug, Rocket, ScrollText, Settings, Sparkles, SquareTerminal, Users, Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { post } from "@/lib/api";
import { cn } from "./ui";
import { useProject } from "./project-context";

const NAV: { section: string; items: { href: string; label: string; icon: any }[] }[] = [
  { section: "Workspace", items: [
    { href: "/overview", label: "Overview", icon: LayoutDashboard },
    { href: "/projects", label: "Projects", icon: Boxes },
  ] },
  { section: "Build", items: [
    { href: "/providers", label: "Model Providers", icon: Blocks },
    { href: "/prompts", label: "Prompt Studio", icon: Sparkles },
    { href: "/configurations", label: "AI Configurations", icon: Workflow },
    { href: "/datasets", label: "Datasets", icon: Database },
    { href: "/playground", label: "Playground", icon: SquareTerminal },
  ] },
  { section: "Experiment", items: [
    { href: "/evaluators", label: "Evaluators", icon: ClipboardCheck },
    { href: "/experiments", label: "Experiments", icon: FlaskConical },
    { href: "/comparisons", label: "Comparisons", icon: GitCompare },
  ] },
  { section: "Operate", items: [
    { href: "/deployments", label: "Deployments", icon: Rocket },
    { href: "/gateway", label: "AI Gateway", icon: Activity },
    { href: "/traces", label: "Request Traces", icon: BarChart3 },
    { href: "/reviews", label: "Review Queue", icon: AlertTriangle },
    { href: "/alerts", label: "Alerts", icon: Bell },
  ] },
  { section: "Manage", items: [
    { href: "/integrations", label: "Integrations", icon: Plug },
    { href: "/api-keys", label: "API Keys", icon: KeyRound },
    { href: "/team", label: "Team Members", icon: Users },
    { href: "/audit-logs", label: "Audit Logs", icon: ScrollText },
    { href: "/settings", label: "Settings", icon: Settings },
  ] },
];

export function Sidebar() {
  const path = usePathname();
  const { me, projects, project, setProjectId, environment, setEnvironment } = useProject();
  return (
    <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r bg-panel">
      <div className="flex items-center gap-2 px-4 pt-4 pb-3">
        <div className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-sm font-bold text-white">M</div>
        <div>
          <div className="text-sm font-semibold leading-tight">ModelXpert</div>
          <div className="text-[11px] text-muted leading-tight">{me?.workspaces.find((w) => w.id === me.workspace_id)?.name ?? "…"}</div>
        </div>
      </div>
      <div className="space-y-2 px-3 pb-3">
        <select value={project?.id ?? ""} onChange={(e) => setProjectId(e.target.value)}
          className="h-8 w-full rounded-lg border bg-panel-2 px-2 text-xs">
          {projects.length === 0 && <option value="">No projects yet</option>}
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={environment} onChange={(e) => setEnvironment(e.target.value)} className="h-8 w-full rounded-lg border bg-panel-2 px-2 text-xs">
          <option value="development">Environment: Development</option>
        </select>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 pb-4">
        {NAV.map((g) => (
          <div key={g.section} className="mt-3">
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">{g.section}</div>
            {g.items.map((it) => {
              const active = path === it.href || path.startsWith(it.href + "/");
              const Icon = it.icon;
              return (
                <Link key={it.href} href={it.href}
                  className={cn("flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm", active ? "bg-accent-soft text-accent font-medium" : "text-muted hover:bg-panel-2 hover:text-text")}>
                  <Icon className="h-4 w-4" /> {it.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="border-t p-3">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium">{me?.user.name}</div>
            <div className="truncate text-[11px] text-muted">{me?.role}</div>
          </div>
          <button title="Sign out" className="rounded p-1.5 text-muted hover:bg-panel-2"
            onClick={async () => { await post("/auth/logout"); window.location.href = "/login"; }}>
            <LogOut className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted"><span className="h-1.5 w-1.5 rounded-full bg-good" /> Flagsmith connected</div>
      </div>
    </aside>
  );
}

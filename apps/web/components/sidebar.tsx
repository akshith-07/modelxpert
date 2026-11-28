"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown, LogOut, PanelLeft, Search } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api, post } from "@/lib/api";
import { NAV } from "./shell/nav";
import { cn } from "./ui";
import { useProject } from "./project-context";

function Logo() {
  return (
    <div className="grid h-8 w-8 flex-none place-items-center rounded-[9px] shadow-[0_6px_18px_-6px_var(--accent-ring)]"
      style={{ background: "conic-gradient(from 210deg, var(--accent), #5fb3ff, var(--good), var(--accent))" }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m4 18 5-12 3 7 3-4 5 9" /></svg>
    </div>
  );
}

export function Sidebar({ collapsed, onToggleCollapse, onOpenPalette, onNavigate }: {
  collapsed: boolean; onToggleCollapse: () => void; onOpenPalette: () => void; onNavigate?: () => void;
}) {
  const path = usePathname();
  const { me, projects, project, setProjectId, environment } = useProject();
  // live counters for the nav (cheap list endpoints)
  const exps = useQuery({ queryKey: ["nav-experiments"], queryFn: () => api<{ status: string }[]>("/experiments"), refetchInterval: 15000, enabled: !!me });
  const running = (exps.data ?? []).filter((e) => e.status === "running").length;
  const workspace = me?.workspaces.find((w) => w.id === me.workspace_id)?.name ?? "…";

  return (
    <aside className="flex h-full flex-col border-r bg-bg-elev/90 backdrop-blur-xl" aria-label="Primary">
      <div className={cn("flex items-center gap-2.5 px-4 pt-4 pb-3", collapsed && "justify-center px-0")}>
        <Logo />
        {!collapsed && (
          <div className="min-w-0">
            <div className="text-[14px] font-semibold leading-tight tracking-tight">ModelXpert</div>
            <div className="truncate text-[11.5px] leading-tight text-muted">{workspace}</div>
          </div>
        )}
      </div>

      {!collapsed && (
        <label className="relative mx-3 mb-2 flex cursor-pointer items-center gap-2.5 rounded-[10px] border bg-panel px-2.5 py-2 transition hover:border-border-strong">
          <span className="h-2 w-2 flex-none rounded-full bg-good shadow-[0_0_0_3px_var(--good-soft)]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{project?.name ?? "No project"}</span>
            <span className="block text-[11px] text-muted capitalize">{environment} · Flagsmith</span>
          </span>
          <ChevronsUpDown className="h-3.5 w-3.5 text-muted" />
          <select aria-label="Switch project" value={project?.id ?? ""} onChange={(e) => setProjectId(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0">
            {projects.length === 0 && <option value="">No projects yet</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}

      <button onClick={onOpenPalette} title="Search (⌘K)"
        className={cn("mx-3 mb-1 flex items-center gap-2 rounded-[10px] border px-2.5 py-[7px] text-[13px] text-muted transition hover:bg-panel-2 hover:text-text-2", collapsed && "mx-auto justify-center px-2.5")}>
        <Search className="h-[15px] w-[15px]" />
        {!collapsed && <><span>Search or jump to…</span><kbd className="ml-auto rounded-[5px] border bg-panel px-1.5 font-mono text-[10.5px]">⌘K</kbd></>}
      </button>

      <nav className="flex-1 overflow-y-auto px-2.5 pb-4">
        {NAV.map((g) => (
          <div key={g.section} className="mt-3.5">
            {!collapsed && <div className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">{g.section}</div>}
            {g.items.map((it) => {
              const active = path === it.href || path.startsWith(it.href + "/");
              const Icon = it.icon;
              const count = it.href === "/experiments" && running ? running : null;
              return (
                <Link key={it.href} href={it.href} onClick={onNavigate} title={collapsed ? it.label : undefined}
                  className={cn("relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13.5px] transition-colors",
                    collapsed && "justify-center",
                    active ? "bg-accent-soft text-text before:absolute before:-left-2.5 before:inset-y-[7px] before:w-[3px] before:rounded-r before:bg-accent"
                      : "text-text-2 hover:bg-panel-2 hover:text-text")}>
                  <Icon className={cn("h-[17px] w-[17px] flex-none", active ? "text-accent" : "opacity-85")} />
                  {!collapsed && <span className="truncate">{it.label}</span>}
                  {!collapsed && count !== null && (
                    <span className="ml-auto flex items-center gap-1 font-mono text-[11px] text-info"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" />{count}</span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className={cn("flex items-center gap-2.5 border-t p-3", collapsed && "flex-col")}>
        <div className="grid h-[30px] w-[30px] flex-none place-items-center rounded-full text-[12px] font-semibold text-white"
          style={{ background: "linear-gradient(135deg, #8b7cf6, #34d3a8)" }}>
          {(me?.user.name ?? "?").split(" ").map((s) => s[0]).join("").slice(0, 2).toUpperCase()}
        </div>
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{me?.user.name}</div>
            <div className="text-[11.5px] capitalize text-muted">{me?.role}</div>
          </div>
        )}
        <button title="Sign out" aria-label="Sign out" className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-text"
          onClick={async () => { await post("/auth/logout"); window.location.href = "/login"; }}>
          <LogOut className="h-4 w-4" />
        </button>
        <button title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label="Toggle sidebar" onClick={onToggleCollapse}
          className="hidden h-8 w-8 place-items-center rounded-lg text-muted hover:bg-panel-2 hover:text-text md:grid">
          <PanelLeft className="h-4 w-4" />
        </button>
      </div>
    </aside>
  );
}

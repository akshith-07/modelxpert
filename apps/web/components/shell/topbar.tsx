"use client";

import { useQuery } from "@tanstack/react-query";
import { Menu, Moon, Plus, Search, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api";
import { useProject } from "../project-context";
import { navLabel } from "./nav";
import { useTheme } from "./theme";

const iconBtn = "grid h-[34px] w-[34px] place-items-center rounded-[9px] border bg-panel text-text-2 transition hover:border-border-strong hover:bg-panel-2 hover:text-text active:scale-95";

export function Topbar({ onMenu, onOpenPalette }: { onMenu: () => void; onOpenPalette: () => void }) {
  const path = usePathname();
  const { project, me } = useProject();
  const [theme, toggleTheme] = useTheme();
  const fs = useQuery({
    queryKey: ["topbar-flagsmith"], enabled: !!me, refetchInterval: 60000, retry: 0,
    queryFn: () => api<{ connected: boolean; self_hosted?: boolean }>("/integrations/flagsmith"),
  });
  const connected = fs.data?.connected;

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-bg/75 px-4 backdrop-blur-xl md:px-6">
      <button className={`${iconBtn} md:hidden`} onClick={onMenu} aria-label="Open navigation"><Menu className="h-[17px] w-[17px]" /></button>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[13px] text-muted">
        {project && <span className="hidden truncate sm:inline">{project.name}</span>}
        {project && <span className="hidden sm:inline">/</span>}
        <span className="truncate font-medium text-text">{navLabel(path)}</span>
      </nav>
      <div className="ml-auto flex items-center gap-2">
        <Link href="/integrations" title="Flagsmith connection"
          className="hidden items-center gap-2 rounded-full border bg-panel px-2.5 py-1 text-xs text-text-2 transition hover:border-border-strong lg:inline-flex">
          <span className="relative flex h-[7px] w-[7px]">
            {connected && <span className="absolute inset-0 animate-ping rounded-full bg-good opacity-50" />}
            <span className={`relative h-[7px] w-[7px] rounded-full ${connected === undefined ? "bg-muted" : connected ? "bg-good" : "bg-bad"}`} />
          </span>
          {connected === undefined ? "Checking Flagsmith…" : connected ? `Flagsmith ${fs.data?.self_hosted ? "self-hosted" : "connected"}` : "Flagsmith unreachable"}
        </Link>
        <button className={iconBtn} onClick={onOpenPalette} aria-label="Search (⌘K)"><Search className="h-[17px] w-[17px]" /></button>
        <button className={iconBtn} onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
          {theme === "dark" ? <Sun className="h-[17px] w-[17px]" /> : <Moon className="h-[17px] w-[17px]" />}
        </button>
        <Link href="/experiments/new"
          className="inline-flex h-[34px] items-center gap-2 rounded-[9px] bg-accent px-3 text-[13px] font-medium text-white shadow-[0_6px_20px_-8px_var(--accent-ring)] transition hover:bg-accent-strong max-sm:w-[34px] max-sm:justify-center max-sm:px-0">
          <Plus className="h-4 w-4" /><span className="max-sm:hidden">New experiment</span>
        </Link>
      </div>
    </header>
  );
}

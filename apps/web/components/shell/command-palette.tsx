"use client";

import { useQuery } from "@tanstack/react-query";
import { FlaskConical, Moon, Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useProject } from "../project-context";
import { cn } from "../ui";
import { ALL_NAV } from "./nav";
import { useTheme } from "./theme";

type Cmd = { id: string; label: string; hint: string; icon: ReactNode; run: () => void; keywords?: string };

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { me, projects, setProjectId } = useProject();
  const [, toggleTheme] = useTheme();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const exps = useQuery({ queryKey: ["palette-experiments"], enabled: open && !!me,
    queryFn: () => api<{ id: string; name: string; status: string; project_name?: string }[]>("/experiments") });

  const cmds: Cmd[] = useMemo(() => [
    ...ALL_NAV.map((n) => { const I = n.icon; return { id: n.href, label: n.label, hint: n.section, icon: <I className="h-4 w-4" />, keywords: n.keywords, run: () => router.push(n.href) }; }),
    { id: "new-exp", label: "New experiment", hint: "Action", icon: <Plus className="h-4 w-4" />, run: () => router.push("/experiments/new") },
    { id: "theme", label: "Toggle light / dark theme", hint: "Action", icon: <Moon className="h-4 w-4" />, run: () => toggleTheme() },
    ...projects.map((p) => ({ id: "p-" + p.id, label: `Switch to ${p.name}`, hint: "Project", icon: <span className="h-2 w-2 rounded-full bg-good" />, run: () => setProjectId(p.id) })),
    ...(exps.data ?? []).map((e) => ({ id: "e-" + e.id, label: e.name, hint: `Experiment · ${e.status}`, icon: <FlaskConical className="h-4 w-4" />, keywords: e.project_name, run: () => router.push(`/experiments/${e.id}`) })),
  ], [router, toggleTheme, projects, setProjectId, exps.data]);

  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (s ? cmds.filter((c) => `${c.label} ${c.hint} ${c.keywords ?? ""}`.toLowerCase().includes(s)) : cmds).slice(0, 40);
  }, [cmds, q]);

  useEffect(() => { if (open) { setQ(""); setSel(0); setTimeout(() => inputRef.current?.focus(), 30); } }, [open]);
  useEffect(() => { setSel(0); }, [q]);

  if (!open) return null;
  const pick = (c: Cmd | undefined) => { if (!c) return; onClose(); c.run(); };

  return (
    <div className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" onClick={(e) => e.stopPropagation()}
        className="mx-auto mt-[14vh] w-[min(620px,calc(100vw-32px))] animate-rise overflow-hidden rounded-[20px] border bg-bg-elev shadow-pop">
        <div className="flex items-center gap-3 border-b px-5">
          <Search className="h-4 w-4 text-muted" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages, experiments, projects, actions…"
            aria-label="Search" className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              if (e.key === "Enter") { e.preventDefault(); pick(items[sel]); }
              if (e.key === "Escape") onClose();
            }} />
          <kbd className="rounded-[5px] border px-1.5 font-mono text-[10.5px] text-muted">esc</kbd>
        </div>
        <div className="max-h-[360px] overflow-y-auto p-2" role="listbox">
          {items.length === 0 && <div className="p-5 text-center text-sm text-muted">No results for “{q}”</div>}
          {items.map((c, i) => (
            <button key={c.id} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => pick(c)}
              className={cn("flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-[13.5px]", i === sel ? "bg-accent-soft text-text" : "text-text-2")}>
              <span className="text-muted">{c.icon}</span>
              <span className="truncate">{c.label}</span>
              <span className="ml-auto whitespace-nowrap text-[11.5px] text-muted">{c.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

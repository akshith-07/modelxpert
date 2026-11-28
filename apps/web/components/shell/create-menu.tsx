"use client";

import { Blocks, ChevronDown, Database, FlaskConical, Plus, Sparkles, SquareTerminal, Workflow, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cn } from "../ui";

type Item = { label: string; hint: string; href: string; icon: LucideIcon; step: string };

// Ordered like the workflow: connect → build → try → prove. No single action is promoted as "the" main one.
const ITEMS: Item[] = [
  { step: "Connect", label: "Connect a provider", hint: "Add an API key and models", href: "/providers", icon: Blocks },
  { step: "Build", label: "New prompt version", hint: "Write or improve a prompt", href: "/prompts", icon: Sparkles },
  { step: "Build", label: "New configuration", hint: "Model + prompt + settings", href: "/configurations/new", icon: Workflow },
  { step: "Build", label: "New dataset", hint: "Test inputs with expected answers", href: "/datasets", icon: Database },
  { step: "Try", label: "Try in Playground", hint: "One input, several setups side by side", href: "/playground", icon: SquareTerminal },
  { step: "Prove", label: "New experiment", hint: "Fair A/B test assigned by Flagsmith", href: "/experiments/new", icon: FlaskConical },
];

export function CreateMenu() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
  useEffect(() => { if (open) items.current[active]?.focus(); }, [open, active]);

  const go = (href: string) => { setOpen(false); router.push(href); };

  return (
    <div ref={wrap} className="relative">
      <button ref={trigger} type="button" aria-label="Create" aria-haspopup="menu" aria-expanded={open} onClick={() => { setActive(0); setOpen((o) => !o); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setActive(0); setOpen(true); } }}
        className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] bg-accent px-3 text-[13px] font-medium text-white shadow-[0_6px_20px_-8px_var(--accent-ring)] transition hover:bg-accent-strong max-sm:w-[34px] max-sm:justify-center max-sm:px-0">
        <Plus className="h-4 w-4" /><span className="max-sm:hidden">Create</span>
        <ChevronDown className={cn("h-3.5 w-3.5 opacity-80 transition-transform max-sm:hidden", open && "rotate-180")} />
      </button>
      {open && (
        <div role="menu" aria-label="Create"
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Tab") { setOpen(false); trigger.current?.focus(); if (e.key === "Escape") e.preventDefault(); return; }
            if (e.key === "Home") { e.preventDefault(); setActive(0); }
            if (e.key === "End") { e.preventDefault(); setActive(ITEMS.length - 1); }
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % ITEMS.length); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + ITEMS.length) % ITEMS.length); }
          }}
          className="absolute right-0 z-50 mt-2 w-[300px] max-w-[calc(100vw-32px)] animate-rise overflow-hidden rounded-[14px] border bg-bg-elev p-1.5 shadow-pop">
          {ITEMS.map((it, i) => {
            const Icon = it.icon;
            const newStep = i === 0 || ITEMS[i - 1].step !== it.step;
            return (
              <div key={it.href + it.label}>
                {newStep && <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">{it.step}</div>}
                <button ref={(el) => { items.current[i] = el; }} role="menuitem" type="button" onClick={() => go(it.href)}
                  onMouseEnter={() => setActive(i)}
                  className={cn("flex w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left outline-none", i === active ? "bg-accent-soft" : "")}>
                  <span className="grid h-8 w-8 flex-none place-items-center rounded-[9px] bg-panel-2 text-accent"><Icon className="h-4 w-4" /></span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium text-text">{it.label}</span>
                    <span className="block truncate text-[11.5px] text-muted">{it.hint}</span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

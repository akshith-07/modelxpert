"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Blocks, Check, FlaskConical, Rocket, Sparkles, SquareTerminal, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { Project } from "../project-context";
import { cn } from "../ui";
import { api } from "@/lib/api";

type Step = {
  key: string; title: string; icon: LucideIcon; href: string; cta: string; done: boolean | null;
  value: string; unit: string; sub: string; hint: string;
};

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/**
 * The order to work in, for the current project: Connect → Build → Try → Prove → Ship.
 * Every tick and count comes from the API; nothing is assumed.
 */
export function WorkflowStrip({ project }: { project: Project }) {
  const pid = project.id;
  const providers = useQuery({ queryKey: ["wf-providers"], queryFn: () => api<{ enabled: boolean; models: { enabled: boolean }[] }[]>("/providers") });
  const prompts = useQuery({ queryKey: ["wf-prompts", pid], queryFn: () => api<{ versions: { status: string }[] }[]>(`/projects/${pid}/prompts`) });
  const configs = useQuery({ queryKey: ["wf-configs", pid], queryFn: () => api<unknown[]>(`/projects/${pid}/configs`) });
  const datasets = useQuery({ queryKey: ["wf-datasets", pid], queryFn: () => api<{ versions: { status: string }[] }[]>(`/projects/${pid}/datasets`) });
  const tries = useQuery({ queryKey: ["wf-playground", pid], queryFn: () => api<{ total: number }>(`/projects/${pid}/traces?source=playground&limit=1`) });
  const exps = useQuery({ queryKey: ["wf-experiments", pid], queryFn: () => api<{ status: string; best: { chance_to_win: number } | null }[]>(`/projects/${pid}/experiments`) });
  const dep = useQuery({
    queryKey: ["wf-deployment", pid], retry: 0,
    queryFn: () => api<{ exists: boolean; effective?: { mode: string; candidate_pct: number }; deployment?: { stable_config_id: string | null; kill_switch: boolean } }>(`/projects/${pid}/deployment`),
  });

  const loaded = (q: { data?: unknown; isError: boolean }) => q.data !== undefined || q.isError;

  const usable = (providers.data ?? []).filter((p) => p.enabled && p.models.some((m) => m.enabled));
  const models = usable.reduce((n, p) => n + p.models.filter((m) => m.enabled).length, 0);
  const published = (prompts.data ?? []).reduce((n, t) => n + t.versions.filter((v) => v.status === "published").length, 0);
  const nConfigs = configs.data?.length ?? 0;
  const frozen = (datasets.data ?? []).reduce((n, d) => n + d.versions.filter((v) => v.status === "frozen").length, 0);
  const nTries = tries.data?.total ?? 0;
  const expList = exps.data ?? [];
  const withResults = expList.filter((e) => e.best);
  const winners = withResults.filter((e) => (e.best?.chance_to_win ?? 0) >= 0.95);
  const d = dep.data;
  const shipped = !!d?.exists && !!d.deployment?.stable_config_id;
  const canary = shipped && !d?.deployment?.kill_switch ? d?.effective?.candidate_pct ?? 0 : 0;

  const steps: Step[] = [
    {
      key: "connect", title: "Connect", icon: Blocks, href: "/providers", cta: "Providers",
      done: loaded(providers) ? usable.length > 0 : null,
      value: String(models), unit: models === 1 ? "model" : "models",
      sub: usable.length ? `from ${plural(usable.length, "provider")}` : "No provider connected",
      hint: "Add an API key and register models",
    },
    {
      key: "build", title: "Build", icon: Sparkles, href: published ? (nConfigs ? "/datasets" : "/configurations/new") : "/prompts",
      cta: published ? (nConfigs ? "Datasets" : "New configuration") : "Prompt Studio",
      done: loaded(prompts) && loaded(configs) && loaded(datasets) ? published > 0 && nConfigs > 0 && frozen > 0 : null,
      value: String(nConfigs), unit: nConfigs === 1 ? "config" : "configs",
      sub: `${plural(published, "prompt")} · ${plural(frozen, "dataset")}`,
      hint: "Published prompts, configurations (model + prompt) and frozen test data",
    },
    {
      key: "try", title: "Try", icon: SquareTerminal, href: "/playground", cta: "Playground",
      done: loaded(tries) ? nTries > 0 : null,
      value: String(nTries), unit: nTries === 1 ? "run" : "runs",
      sub: nTries ? "side-by-side checks" : "Not tried yet",
      hint: "One input, several setups side by side. Not sent to Flagsmith",
    },
    {
      key: "prove", title: "Prove", icon: FlaskConical, href: expList.length ? "/experiments" : "/experiments/new", cta: expList.length ? "Experiments" : "New experiment",
      done: loaded(exps) ? withResults.length > 0 : null,
      value: String(winners.length), unit: winners.length === 1 ? "winner" : "winners",
      sub: expList.length ? `of ${plural(expList.length, "experiment")}` : "No experiment yet",
      hint: "Flagsmith assigns traffic and computes the Bayesian result",
    },
    {
      key: "ship", title: "Ship", icon: Rocket, href: "/deployments", cta: "Deployments",
      done: loaded(dep) ? shipped : null,
      value: !shipped ? "—" : d?.deployment?.kill_switch ? "Stable" : canary > 0 ? `${Math.round(canary)}%` : "100%",
      unit: !shipped ? "" : d?.deployment?.kill_switch ? "only" : canary > 0 ? "canary" : "stable",
      sub: !shipped ? "Not deployed" : d?.deployment?.kill_switch ? "Kill switch on" : canary > 0 ? "on the candidate config" : "Stable configuration live",
      hint: "Human-approved release through Flagsmith flags, with a kill switch",
    },
  ];
  const current = steps.findIndex((s) => s.done === false);
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <section aria-label={`Workflow for ${project.name}`} className="min-w-0 overflow-hidden rounded-[14px] border bg-panel shadow-card">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-4 pb-3.5">
        <div className="min-w-0">
          <h3 className="text-[14.5px] font-semibold tracking-tight">From idea to production</h3>
          <p className="mt-0.5 text-xs text-muted">
            <b className="font-medium text-text-2">{project.name}</b> · try ideas in the Playground, prove them with an Experiment
          </p>
        </div>
        <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap",
          doneCount === steps.length ? "bg-good-soft text-good" : "bg-panel-2 text-text-2")}>
          {doneCount === steps.length && <Check className="h-3.5 w-3.5" />}
          {doneCount} of {steps.length} steps done
        </span>
      </header>

      <ol className="grid border-t sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((s, i) => {
          const Icon = s.icon;
          const isCurrent = i === current;
          return (
            <li key={s.key} className={cn("min-w-0",
              i < steps.length - 1 ? "border-b lg:border-r lg:border-b-0" : "sm:max-lg:col-span-2",
              i % 2 === 0 && i < steps.length - 1 && "sm:max-lg:border-r")}>
              <Link href={s.href} title={s.hint}
                className={cn("group relative flex h-full flex-col gap-3 px-5 pt-5 pb-4 transition-colors hover:bg-panel-2/70",
                  isCurrent && "bg-accent-soft hover:bg-accent-soft")}>
                {/* segment of the progress rail */}
                <span aria-hidden className={cn("absolute inset-x-0 top-0 h-[3px]",
                  s.done ? "bg-good" : isCurrent ? "bg-accent" : "bg-border")} />

                <div className="flex items-center gap-2.5">
                  <span className={cn("grid h-7 w-7 flex-none place-items-center rounded-full text-[12px] font-semibold",
                    s.done ? "bg-good-soft text-good" : isCurrent ? "bg-accent text-white" : "border border-border-strong text-muted")}>
                    {s.done ? <Check className="h-4 w-4" strokeWidth={2.6} /> : i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="mono block text-[10.5px] tracking-[0.08em] text-muted uppercase">Step {i + 1}</span>
                    <span className="block text-[14px] leading-tight font-semibold">{s.title}</span>
                  </span>
                  <Icon className={cn("ml-auto h-[18px] w-[18px] flex-none", isCurrent ? "text-accent" : "text-muted/80")} />
                </div>

                <div className="min-w-0">
                  {s.done === null ? <div className="h-7 w-20 animate-pulse rounded bg-panel-2" /> : (
                    <div className="flex items-baseline gap-1.5">
                      <span className="tabular text-[24px] leading-none font-semibold tracking-tight">{s.value}</span>
                      {s.unit && <span className="text-[13px] text-text-2">{s.unit}</span>}
                    </div>
                  )}
                  <div className="mt-1.5 truncate text-[12.5px] text-muted">{s.done === null ? " " : s.sub}</div>
                </div>

                <span className={cn("mt-auto inline-flex items-center gap-1 text-[12.5px] font-medium",
                  isCurrent ? "text-accent" : "text-muted group-hover:text-accent")}>
                  {isCurrent ? "Do this next: " : ""}{s.cta}
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

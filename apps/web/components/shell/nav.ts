import {
  Activity, AlertTriangle, BarChart3, Bell, Blocks, Boxes, ClipboardCheck, Database, FlaskConical, GitCompare, KeyRound,
  LayoutDashboard, Plug, Rocket, ScrollText, Settings, Sparkles, SquareTerminal, Users, Workflow, type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; keywords?: string };
export type NavGroup = { section: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  { section: "Workspace", items: [
    { href: "/overview", label: "Overview", icon: LayoutDashboard, keywords: "dashboard home kpi" },
    { href: "/projects", label: "Projects", icon: Boxes },
  ] },
  { section: "Build", items: [
    { href: "/providers", label: "Model providers", icon: Blocks, keywords: "openai gemini groq ollama keys" },
    { href: "/prompts", label: "Prompt Studio", icon: Sparkles, keywords: "versions templates" },
    { href: "/configurations", label: "AI configurations", icon: Workflow },
    { href: "/datasets", label: "Datasets", icon: Database, keywords: "samples import" },
    { href: "/playground", label: "Playground", icon: SquareTerminal },
  ] },
  { section: "Experiment", items: [
    { href: "/evaluators", label: "Evaluators", icon: ClipboardCheck, keywords: "suites" },
    { href: "/experiments", label: "Experiments", icon: FlaskConical, keywords: "a/b flagsmith" },
    { href: "/comparisons", label: "Comparisons", icon: GitCompare, keywords: "leaderboard" },
  ] },
  { section: "Operate", items: [
    { href: "/deployments", label: "Deployments", icon: Rocket, keywords: "release rollout kill switch" },
    { href: "/gateway", label: "AI gateway", icon: Activity },
    { href: "/traces", label: "Request traces", icon: BarChart3 },
    { href: "/reviews", label: "Review queue", icon: AlertTriangle },
    { href: "/alerts", label: "Alerts", icon: Bell },
  ] },
  { section: "Manage", items: [
    { href: "/integrations", label: "Integrations", icon: Plug, keywords: "flagsmith" },
    { href: "/api-keys", label: "API keys", icon: KeyRound },
    { href: "/team", label: "Team", icon: Users },
    { href: "/audit-logs", label: "Audit log", icon: ScrollText },
    { href: "/settings", label: "Settings", icon: Settings },
  ] },
];

export const ALL_NAV = NAV.flatMap((g) => g.items.map((i) => ({ ...i, section: g.section })));

export function navLabel(pathname: string): string {
  if (pathname.startsWith("/experiments/new")) return "New experiment";
  if (/^\/experiments\/[^/]+/.test(pathname)) return "Experiment";
  if (/^\/datasets\/[^/]+/.test(pathname)) return "Dataset";
  if (pathname.startsWith("/configurations/new")) return "New configuration";
  return ALL_NAV.find((i) => pathname === i.href || pathname.startsWith(i.href + "/"))?.label ?? "ModelXpert";
}

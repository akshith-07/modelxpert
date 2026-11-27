"use client";

import { useQuery } from "@tanstack/react-query";
import { createContext, ReactNode, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";

export type Project = {
  id: string; name: string; slug: string; description: string; task_type: string; default_suite_id: string | null;
  budget_usd: number | null; experiments: number; requests: number; output_schema: unknown; input_schema: unknown;
  data_retention_days: number | null; store_payloads: boolean;
};

export type Me = {
  user: { id: string; email: string; name: string };
  role: string; workspace_id: string; workspaces: { id: string; name: string; role: string }[];
};

type Ctx = {
  me: Me | undefined; projects: Project[]; project: Project | undefined; setProjectId: (id: string) => void;
  environment: string; setEnvironment: (e: string) => void; refetchProjects: () => void;
  /** True while /me or /projects is still loading. When false and `project` is undefined, there is no
   * project to show (none exist, or loading failed): pages should render an empty state, not a spinner. */
  loading: boolean;
};

const C = createContext<Ctx | null>(null);
const KEY = "mx.project";

export function ProjectProvider({ children }: { children: ReactNode }) {
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/me") });
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api<Project[]>("/projects"), enabled: !!me.data });
  const [projectId, setPid] = useState<string | null>(null);
  const [environment, setEnvironment] = useState("development");
  useEffect(() => {
    try { setPid(localStorage.getItem(KEY)); } catch { /* storage unavailable */ }
  }, []);
  const list = projects.data ?? [];
  const loading = me.isLoading || (!!me.data && projects.isLoading);
  const project = list.find((p) => p.id === projectId) ?? list[0];
  const setProjectId = (id: string) => {
    setPid(id);
    try { localStorage.setItem(KEY, id); } catch { /* ignore */ }
  };
  return (
    <C.Provider value={{ me: me.data, projects: list, project, setProjectId, environment, setEnvironment, refetchProjects: () => projects.refetch(), loading }}>
      {children}
    </C.Provider>
  );
}

export function useProject() {
  const c = useContext(C);
  if (!c) throw new Error("useProject outside ProjectProvider");
  return c;
}

const RANK = ["viewer", "reviewer", "engineer", "admin", "owner"];
export const can = (role: string | undefined, min: string) => !!role && RANK.indexOf(role) >= RANK.indexOf(min);

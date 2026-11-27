"use client";

import { useQuery } from "@tanstack/react-query";
import { ReactNode } from "react";
import { useProject } from "@/components/project-context";
import { Empty, ErrorBox, LinkButton, Spinner } from "@/components/ui";
import { api } from "@/lib/api";

/** Shows a spinner while projects load, an empty state when the workspace has none, and the page otherwise. */
export function ProjectGate({ children }: { children: ReactNode }) {
  const { project, me } = useProject();
  // Same key and endpoint as the project context, so this reuses its cached request.
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api<unknown[]>("/projects"), enabled: !!me });
  if (project) return <>{children}</>;
  if (projects.error) return <ErrorBox error={projects.error} />;
  if (projects.isSuccess && !projects.data.length) {
    return (
      <Empty title="No project yet" action={<LinkButton href="/projects">Go to Projects</LinkButton>}>
        Prompts and AI configurations belong to a project. Create a project first.
      </Empty>
    );
  }
  return <Spinner />;
}

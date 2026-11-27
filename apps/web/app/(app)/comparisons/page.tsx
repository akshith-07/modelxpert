"use client";

import { useState } from "react";
import { ExperimentCompare } from "@/components/comparisons/experiment-compare";
import { Leaderboard } from "@/components/comparisons/leaderboard";
import { useProject } from "@/components/project-context";
import { PageHeader, Spinner, Tabs } from "@/components/ui";

export default function Comparisons() {
  const { project } = useProject();
  const [tab, setTab] = useState("configs");
  if (!project) return <Spinner />;
  return (
    <div>
      <PageHeader title="Comparisons"
        description="How every configuration performs across all of its traces, kept separate by evidence type, and how experiments compare side by side. Nothing here declares a winner: releases always need human approval." />
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: "configs", label: "Configuration leaderboard" },
        { value: "experiments", label: "Experiment side-by-side" },
      ]} />
      {tab === "configs" ? <Leaderboard key={project.id} projectId={project.id} /> : <ExperimentCompare key={project.id} projectId={project.id} />}
    </div>
  );
}

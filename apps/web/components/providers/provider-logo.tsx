"use client";

import { IconTile } from "@/components/ui";

/** Brand colours per provider kind (same palette as the design prototype's catalog). */
export const KIND_BRAND: Record<string, string> = {
  openai: "#10a37f",
  gemini: "#4285f4",
  anthropic: "#d97757",
  xai: "#111111",
  deepseek: "#4d6bfe",
  groq: "#f55036",
  mistral: "#fa520f",
  openrouter: "#6467f2",
  ollama: "#222222",
  bedrock: "#ff9900",
  azure: "#0078d4",
  openai_compatible: "#6b7084",
};

/** Square provider logo tile: brand colour with the provider's initial. Unknown kinds fall back to the accent tile. */
export function ProviderLogo({ kind, label, size = "lg" }: { kind: string; label?: string; size?: "sm" | "md" | "lg" }) {
  const color = KIND_BRAND[kind];
  const initial = (label || kind || "?").trim().slice(0, 1).toUpperCase();
  const text = size === "lg" ? "text-[14px]" : "text-[11px]";
  if (!color) return <IconTile tone="accent" size={size}><span className={text}>{initial}</span></IconTile>;
  return (
    <IconTile size={size} style={{ background: color, color: "#fff", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.12)" }}>
      <span className={text} aria-hidden="true">{initial}</span>
    </IconTile>
  );
}

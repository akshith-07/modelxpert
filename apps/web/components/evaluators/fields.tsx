"use client";

import { ReactNode, useEffect, useState } from "react";
import { cn, Field, Input, Textarea } from "@/components/ui";

/** Comma- or newline-separated list of strings. Keeps the raw text while typing. */
export function ListInput({ label, hint, value, onChange, placeholder, disabled, multiline }: {
  label: string; hint?: ReactNode; value: string[] | undefined; onChange: (v: string[] | undefined) => void;
  placeholder?: string; disabled?: boolean; multiline?: boolean;
}) {
  const joined = (value ?? []).join(multiline ? "\n" : ", ");
  const [text, setText] = useState(joined);
  const parse = (t: string) => t.split(multiline ? /\n|,/ : /,|\n/).map((x) => x.trim()).filter(Boolean);
  useEffect(() => {
    if (parse(text).join("\u0000") !== (value ?? []).join("\u0000")) setText(joined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
  const update = (t: string) => {
    setText(t);
    const items = parse(t);
    onChange(items.length ? items : undefined);
  };
  return (
    <Field label={label} hint={hint}>
      {multiline
        ? <Textarea className="min-h-20" disabled={disabled} value={text} placeholder={placeholder} onChange={(e) => update(e.target.value)} />
        : <Input disabled={disabled} value={text} placeholder={placeholder} onChange={(e) => update(e.target.value)} />}
    </Field>
  );
}

/** Number input that removes the key when empty. */
export function NumInput({ label, hint, value, onChange, placeholder, disabled, step = "any", min, max }: {
  label: string; hint?: ReactNode; value: number | undefined | null; onChange: (v: number | undefined) => void;
  placeholder?: string; disabled?: boolean; step?: string; min?: number; max?: number;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" step={step} min={min} max={max} disabled={disabled} placeholder={placeholder}
        value={value === undefined || value === null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

export function TextInput({ label, hint, value, onChange, placeholder, disabled, mono }: {
  label: string; hint?: ReactNode; value: string | undefined; onChange: (v: string | undefined) => void;
  placeholder?: string; disabled?: boolean; mono?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input className={mono ? "mono text-[13px]" : undefined} disabled={disabled} placeholder={placeholder} value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
    </Field>
  );
}

/** JSON object editor: only valid JSON objects are propagated; the raw text is kept while invalid. */
export function JsonInput({ label, hint, value, onChange, placeholder, disabled }: {
  label: string; hint?: ReactNode; value: unknown; onChange: (v: Record<string, unknown> | undefined) => void;
  placeholder?: string; disabled?: boolean;
}) {
  const pretty = value === undefined || value === null ? "" : JSON.stringify(value, null, 2);
  const [text, setText] = useState(pretty);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    try {
      if (JSON.stringify(text.trim() ? JSON.parse(text) : undefined) === JSON.stringify(value ?? undefined)) return;
    } catch { /* keep the user's text */ return; }
    setText(pretty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pretty]);
  const update = (t: string) => {
    setText(t);
    if (!t.trim()) { setError(null); onChange(undefined); return; }
    try {
      const v = JSON.parse(t);
      if (typeof v !== "object" || v === null || Array.isArray(v)) { setError("Must be a JSON object"); return; }
      setError(null); onChange(v);
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Field label={label} hint={error ? <span className="text-bad">Invalid JSON: {error}</span> : hint}>
      <Textarea className={cn("min-h-32", error && "border-bad")} disabled={disabled} value={text} placeholder={placeholder} onChange={(e) => update(e.target.value)} />
    </Field>
  );
}

export function Check({ label, checked, onChange, disabled, hint }: {
  label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: ReactNode;
}) {
  return (
    <label className={cn("flex items-start gap-2 text-sm", disabled ? "opacity-70" : "cursor-pointer")}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <span className="block text-xs text-muted">{hint}</span>}</span>
    </label>
  );
}

"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button, Callout, ErrorBox, Field, Input, Modal } from "@/components/ui";
import { patch, post } from "@/lib/api";
import { CatalogEntry, KIND_HINTS, parseOptionalNumber, ProviderRow } from "./types";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Catalog entry when connecting a new provider. */
  entry?: CatalogEntry;
  /** Existing provider when editing. */
  provider?: ProviderRow;
  catalog: CatalogEntry[];
};

export function ConnectProviderModal({ open, onClose, entry, provider, catalog }: Props) {
  const qc = useQueryClient();
  const kind = provider?.kind ?? entry?.kind ?? "";
  const meta = catalog.find((c) => c.kind === kind) ?? entry;
  const hint = KIND_HINTS[kind] ?? {};
  const editing = !!provider;

  const [name, setName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [timeout, setTimeoutS] = useState("60");
  const [retries, setRetries] = useState("2");
  const [spend, setSpend] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setApiKey("");
    if (provider) {
      setName(provider.name);
      setBaseUrl(provider.base_url ?? "");
      setTimeoutS(String(provider.timeout_s));
      setRetries(String(provider.max_retries));
      setSpend(provider.spend_limit_usd === null ? "" : String(provider.spend_limit_usd));
    } else {
      setName(entry?.label ?? "");
      setBaseUrl(entry?.default_base_url ?? "");
      setTimeoutS("60");
      setRetries("2");
      setSpend("");
    }
  }, [open, provider, entry]);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      editing ? patch(`/providers/${provider!.id}`, body) : post("/providers", body),
    onSuccess: () => {
      toast.success(editing ? "Provider updated" : `${name.trim()} connected. Add models, then test the connection.`);
      qc.invalidateQueries({ queryKey: ["providers"] });
      qc.invalidateQueries({ queryKey: ["provider-usage"] });
      onClose();
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const submit = () => {
    setFormError(null);
    const n = name.trim();
    if (!n) return setFormError("Give the connection a name.");
    if (n.length > 120) return setFormError("Name must be 120 characters or fewer.");
    const url = baseUrl.trim();
    if (hint.baseUrl === "required" && !url) return setFormError("This provider needs a base URL.");
    if (url && !/^https?:\/\/\S+$/i.test(url)) return setFormError("Base URL must start with http:// or https://.");
    const t = parseOptionalNumber(timeout, { integer: true, min: 1, label: "Timeout" });
    if (t.error || t.value === null) return setFormError(t.error ?? "Timeout is required.");
    if (t.value > 600) return setFormError("Timeout must be 600 seconds or less.");
    const r = parseOptionalNumber(retries, { integer: true, min: 0, label: "Retries" });
    if (r.error || r.value === null) return setFormError(r.error ?? "Retries is required.");
    if (r.value > 10) return setFormError("Retries must be 10 or fewer.");
    const s = parseOptionalNumber(spend, { min: 0, label: "Spend limit" });
    if (s.error) return setFormError(s.error);
    if (!editing && meta?.needs_key && !apiKey.trim()) return setFormError("This provider needs an API key.");

    const body: Record<string, unknown> = {
      name: n, kind, base_url: url || null, timeout_s: t.value, max_retries: r.value, spend_limit_usd: s.value,
    };
    if (apiKey.trim()) body.api_key = apiKey.trim();
    if (!editing) body.enabled = true;
    save.mutate(body);
  };

  return (
    <Modal open={open} onClose={onClose} title={editing ? `Edit ${provider!.name}` : `Connect ${meta?.label ?? kind}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Connection name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. OpenAI production" autoFocus />
        </Field>
        <Field label={hint.keyLabel ?? "API key"}
          hint={editing
            ? provider!.has_key ? "A key is stored. Leave blank to keep it; type a new key to replace it." : "No key stored yet."
            : meta?.needs_key ? "Stored encrypted. It is never shown again or returned by the API." : "Optional for this provider."}>
          <Input type="password" autoComplete="new-password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            placeholder={editing && provider!.has_key ? "••••••••  (unchanged)" : ""} />
        </Field>
        {(hint.baseUrl || editing || baseUrl) && (
          <Field label={`Base URL${hint.baseUrl === "required" ? "" : " (optional)"}`}>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={hint.baseUrlPlaceholder ?? "Provider default"} />
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Timeout (s)"><Input inputMode="numeric" value={timeout} onChange={(e) => setTimeoutS(e.target.value)} /></Field>
          <Field label="Retries" hint="Transient errors only"><Input inputMode="numeric" value={retries} onChange={(e) => setRetries(e.target.value)} /></Field>
          <Field label="Spend limit (USD)" hint="Blank = no limit"><Input inputMode="decimal" value={spend} onChange={(e) => setSpend(e.target.value)} placeholder="none" /></Field>
        </div>
        {hint.note && <Callout tone="info">{hint.note}</Callout>}
        <ErrorBox error={formError ? new Error(formError) : null} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{editing ? "Save changes" : "Connect"}</Button>
        </div>
      </form>
    </Modal>
  );
}

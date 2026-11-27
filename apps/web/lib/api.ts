"use client";

export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, detail: unknown) {
    super(typeof detail === "string" ? detail : ApiError.describe(detail));
    this.status = status;
    this.detail = detail;
  }
  static describe(detail: unknown): string {
    if (!detail) return "Request failed";
    if (typeof detail === "string") return detail;
    if (typeof detail === "object") {
      const d = detail as Record<string, unknown>;
      if (Array.isArray(d.errors)) return (d.errors as string[]).join(" ");
      if (typeof d.message === "string") return d.message;
      if (Array.isArray(detail)) return (detail as { msg?: string }[]).map((x) => x.msg).join("; ");
    }
    return JSON.stringify(detail);
  }
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: "include",
    ...rest,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(headers || {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login") &&
      !window.location.pathname.startsWith("/register")) {
    window.location.href = "/login";
  }
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) throw new ApiError(res.status, data?.detail ?? data);
  return data as T;
}

export const post = <T = any>(path: string, json?: unknown) => api<T>(path, { method: "POST", json: json ?? {} });
export const patch = <T = any>(path: string, json?: unknown) => api<T>(path, { method: "PATCH", json: json ?? {} });
export const del = <T = any>(path: string) => api<T>(path, { method: "DELETE" });

export async function upload<T = any>(path: string, form: FormData): Promise<T> {
  return api<T>(path, { method: "POST", body: form });
}

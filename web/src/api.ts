export interface JobImage {
  file: string;
  url: string;
}

export interface Job {
  id: string;
  prompt: string;
  state: "queued" | "routing" | "acquiring" | "running" | "done" | "failed" | "cancelled";
  phase: string;
  tool?: "image" | "text";
  workflow?: string;
  resultText?: string;
  resultImages?: JobImage[];
  error?: string;
  createdAt: number;
}

export interface OrchestratorState {
  owner: string;
  vram_used_bytes: number | null;
  active_job: string | null;
  queue_depth: number;
  workflows: string[];
  rc_reachable: boolean;
}

const TOKEN_KEY = "lo_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function storeToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export class MissingKeyError extends Error {
  constructor() {
    super("orchestrator api key is not set");
    this.name = "MissingKeyError";
  }
}

// The orchestrator serves both the GUI and the API from the same server. Behind nginx the
// whole app lives under the VITE_APP_BASE prefix (nginx strips it before forwarding), so API
// calls must be root-absolute WITH the prefix — relative paths would resolve against the
// current page's directory and hit the SPA fallback (index.html) from any deep route.
const API_BASE = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}/${path}`;
}

// All API paths are RELATIVE to API_BASE here (no leading slash): apiUrl adds the single separator.
async function request<T>(path: string, init: RequestInit = {}, tokenOverride?: string): Promise<T> {
  const token = tokenOverride ?? getStoredToken();
  if (token === null || token.length === 0) throw new MissingKeyError();

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");

  const url = apiUrl(path);
  const response = await fetch(url, { ...init, headers });
  if (response.status === 401) {
    if (tokenOverride === undefined) {
      clearToken();
      window.dispatchEvent(new Event("lo:unauthorized"));
    }
    throw new Error("unauthorized");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({ error: response.statusText }))) as { error?: string };
    throw new Error(body.error ?? `request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("json")) {
    throw new Error(
      `expected JSON from ${url} but received "${contentType || "unknown content type"}" — the request was likely misrouted`,
    );
  }
  return (await response.json()) as T;
}

export function probeToken(token: string): Promise<OrchestratorState> {
  return request<OrchestratorState>("api/state", {}, token);
}

export const api = {
  state: () => request<OrchestratorState>("api/state"),
  submitJob: (prompt: string) =>
    request<{ id: string }>("api/jobs", { method: "POST", body: JSON.stringify({ prompt }) }),
  getJob: (id: string) => request<Job>(`api/jobs/${encodeURIComponent(id)}`),
  releaseVram: () => request<{ ok: boolean }>("api/vram/release", { method: "POST" }),
  async fetchArtifactBlobUrl(url: string): Promise<string> {
    const token = getStoredToken();
    // Artifact URLs from the server are relative to the API root ("api/jobs/<id>/artifacts/<file>"),
    // not to the current page, so they must go through apiUrl like every other request.
    const response = await fetch(apiUrl(url), { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error(`artifact fetch failed (${response.status})`);
    return URL.createObjectURL(await response.blob());
  },
};
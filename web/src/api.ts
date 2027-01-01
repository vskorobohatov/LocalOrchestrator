
import type { PluginInfo, PluginTestResult } from './types/plugin';

export interface JobImage {
  file: string;
  url: string;
}

export interface AttachmentRef {
  id: string;
  name: string;
  mime: string;
}

export interface Job {
  id: string;
  prompt: string;
  state: 'queued' | 'routing' | 'acquiring' | 'running' | 'done' | 'failed' | 'cancelled';
  phase: string;
  tool?: 'image' | 'text';
  workflow?: string;
  model?: string;
  escalated?: boolean;
  resultText?: string;
  resultImages?: JobImage[];
  error?: string;
  ownerId?: string;
  conversationId?: string;
  attachments?: AttachmentRef[];
  createdAt: number;
}

export interface OrchestratorState {
  owner: string;
  vram_used_bytes: number | null;
  active_job: string | null;
  queue_depth: number;
  workflows: string[];
  rc_reachable: boolean;
  vision: boolean;
  max_upload_bytes: number;
  max_attachments: number;
}

export interface ConversationSummaryPayload {
  id: string;
  ownerId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface MessagePayload {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  text: string;
  attachments: AttachmentRef[];
  images?: JobImage[];
  jobId?: string;
  state: 'pending' | 'done' | 'failed' | 'cancelled';
  error?: string;
  createdAt: number;
}

export interface UploadResult {
  id: string;
  url: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface AuthUser {
  id: string;
  username: string;
}

export interface UnlockResult {
  ok: true;
  users_exist: boolean;
  allow_registration: boolean;
}

export interface SubmitResult {
  id: string;
  conversation_id?: string;
  user_message_id?: string;
  assistant_message_id?: string;
}

/** SSE events on /api/jobs/:id/stream (mirrors src/events.ts on the server). */
export type JobEvent =
  | { type: 'state'; job: Job }
  | { type: 'delta'; text: string }
  | { type: 'snapshot'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'reasoning_snapshot'; text: string }
  | { type: 'reset' }
  | { type: 'progress'; value: number; max: number; node?: string }
  | { type: 'done'; job: Job }
  | { type: 'cancelled' }
  | { type: 'error'; message: string };


const OPERATOR_TOKEN_KEY = 'lo_token';
const SESSION_TOKEN_KEY = 'lo_session';
const IDENTITY_KEY = 'lo_identity';

export interface OfflineIdentity {
  username: string;
  savedAt: number;
}

export function saveOfflineIdentity(username: string): void {
  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify({ username, savedAt: Date.now() }));
  } catch {
  }
}

export function loadOfflineIdentity(): OfflineIdentity | null {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineIdentity>;
    if (typeof parsed.username !== 'string' || parsed.username.length === 0) return null;
    return { username: parsed.username, savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0 };
  } catch {
    return null;
  }
}

export function clearOfflineIdentity(): void {
  try {
    localStorage.removeItem(IDENTITY_KEY);
  } catch {
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(OPERATOR_TOKEN_KEY);
}

export function storeToken(token: string): void {
  localStorage.setItem(OPERATOR_TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(OPERATOR_TOKEN_KEY);
}

export function getSessionToken(): string | null {
  return localStorage.getItem(SESSION_TOKEN_KEY);
}

export function storeSessionToken(token: string): void {
  localStorage.setItem(SESSION_TOKEN_KEY, token);
}

export function clearSessionToken(): void {
  localStorage.removeItem(SESSION_TOKEN_KEY);
}

/** Session wins for day-to-day calls; the operator token is the fallback/admin path. */
function activeToken(): string | null {
  return getSessionToken() ?? getStoredToken();
}

export class MissingKeyError extends Error {
  constructor() {
    super('orchestrator api key is not set');
    this.name = 'MissingKeyError';
  }
}

/** True when a fetch failed because the host did not answer at all, as opposed to answering with an error. */
export function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

const API_BASE = (import.meta.env.VITE_APP_BASE ?? '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}/${path}`;
}

async function request<T>(path: string, init: RequestInit = {}, tokenOverride?: string): Promise<T> {
  const token = tokenOverride ?? activeToken();
  if (token === null || token.length === 0) throw new MissingKeyError();

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body !== undefined && !(init.body instanceof Blob) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const url = apiUrl(path);
  const response = await fetch(url, { ...init, headers });
  if (response.status === 401) {
    if (tokenOverride === undefined) {
      if (token === getSessionToken()) clearSessionToken();
      else clearToken();
      window.dispatchEvent(new Event('lo:unauthorized'));
    }
    throw new Error('unauthorized');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({ error: response.statusText }))) as { error?: string };
    throw new Error(body.error ?? `request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    throw new Error(
      `expected JSON from ${url} but received "${contentType || 'unknown content type'}" - the request was likely misrouted`,
    );
  }
  return (await response.json()) as T;
}

/** Fetches an auth-protected resource (artifact or upload) as an object URL. */
export async function fetchBlobUrl(url: string): Promise<string> {
  const token = activeToken();
  const response = await fetch(apiUrl(url), { headers: token === null ? {} : { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`resource fetch failed (${response.status})`);
  return URL.createObjectURL(await response.blob());
}


/** Step 1: validate the operator token. The only endpoint that needs no credential. */
export async function unlock(token: string): Promise<UnlockResult> {
  const response = await fetch(apiUrl('api/auth/unlock'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const body = (await response.json().catch(() => ({}))) as Partial<UnlockResult> & { error?: string };
  if (!response.ok || body.ok !== true) throw new Error(body.error ?? `unlock failed (${response.status})`);
  return body as UnlockResult;
}

/** Step 2: account operations. Login/register require the operator token as Bearer. */
async function withOperatorToken<T>(path: string, body: unknown): Promise<T> {
  const operator = getStoredToken();
  if (operator === null) throw new Error('operator token is not set');
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) }, operator);
}

export function login(username: string, password: string): Promise<{ token: string; user: AuthUser }> {
  return withOperatorToken('api/auth/login', { username, password });
}

export function register(username: string, password: string): Promise<{ token: string; user: AuthUser }> {
  return withOperatorToken('api/auth/register', { username, password });
}

export function fetchMe(): Promise<{ user: AuthUser | null; isAdmin: boolean }> {
  return request('api/auth/me');
}

export async function logout(): Promise<void> {
  try {
    await request('api/auth/logout', { method: 'POST' });
  } catch {
  }
  clearSessionToken();
}

export function changePassword(current: string, next: string): Promise<{ ok: boolean }> {
  return request('api/auth/password', { method: 'PATCH', body: JSON.stringify({ current, next }) });
}

export function deleteAccount(password: string): Promise<{ ok: boolean }> {
  return request('api/auth/account', { method: 'DELETE', body: JSON.stringify({ password }) });
}


/**
 * Reads the job's SSE stream. EventSource cannot send an Authorization header, so
 * this is fetch + ReadableStream with a hand-rolled frame parser. Resolves when the
 * server closes the stream (terminal event) or the signal aborts; throws on network
 * errors so callers can retry/fall back to polling.
 */
export async function streamJob(jobId: string, onEvent: (event: JobEvent) => void, signal?: AbortSignal): Promise<void> {
  const token = activeToken();
  if (token === null) throw new MissingKeyError();
  const response = await fetch(apiUrl(`api/jobs/${encodeURIComponent(jobId)}/stream`), {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
    signal,
  });
  if (!response.ok || response.body === null) {
    if (response.status === 401) {
      clearSessionToken();
      clearToken();
      window.dispatchEvent(new Event('lo:unauthorized'));
    }
    throw new Error(`stream failed (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue; // ": ping" heartbeats
        try {
          onEvent(JSON.parse(line.slice(5)) as JobEvent);
        } catch {
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}


export const api = {
  state: () => request<OrchestratorState>('api/state'),

  listConversations: () =>
    request<{ conversations: ConversationSummaryPayload[] }>('api/conversations').then((r) => r.conversations),
  createConversation: (title?: string) =>
    request<{ conversation: ConversationSummaryPayload }>('api/conversations', {
      method: 'POST',
      body: JSON.stringify(title === undefined ? {} : { title }),
    }).then((r) => r.conversation),
  getConversation: (id: string) =>
    request<{ conversation: ConversationSummaryPayload; messages: MessagePayload[] }>(
      `api/conversations/${encodeURIComponent(id)}`,
    ),
  renameConversation: (id: string, title: string) =>
    request<{ conversation: ConversationSummaryPayload }>(`api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  addMessage: (conversationId: string, role: 'user' | 'assistant', text: string) =>
    request<{ message: MessagePayload }>(`api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ role, text }),
    }).then((r) => r.message),
  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  uploadImage: (file: File | Blob, name: string): Promise<UploadResult> => {
    const token = activeToken();
    if (token === null) return Promise.reject(new MissingKeyError());
    return (async () => {
      const response = await fetch(apiUrl(`api/uploads?name=${encodeURIComponent(name)}`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type },
        body: file,
      });
      const body = (await response.json().catch(() => ({ error: response.statusText }))) as UploadResult & { error?: string };
      if (!response.ok) throw new Error(body.error ?? `upload failed (${response.status})`);
      return body;
    })();
  },
  deleteUpload: (id: string) =>
    request<{ ok: boolean }>(`api/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  submitJob: (input: { prompt: string; conversationId?: string; attachments?: string[] }) =>
    request<SubmitResult>('api/jobs', {
      method: 'POST',
      body: JSON.stringify({
        prompt: input.prompt,
        ...(input.conversationId === undefined ? {} : { conversation_id: input.conversationId }),
        ...(input.attachments === undefined || input.attachments.length === 0 ? {} : { attachments: input.attachments }),
      }),
    }),
  getJob: (id: string) => request<Job>(`api/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id: string) => request<{ ok: boolean }>(`api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  releaseVram: () => request<{ ok: boolean }>('api/vram/release', { method: 'POST' }),

  listPlugins: () => request<{ plugins: PluginInfo[] }>('api/plugins').then((r) => r.plugins),
  setPluginEnabled: (id: string, enabled: boolean) =>
    request<{ plugins: PluginInfo[] }>(`api/plugins/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }).then((r) => r.plugins),
  testPlugin: (id: string, query?: string) =>
    request<PluginTestResult>(`api/plugins/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: JSON.stringify(query === undefined ? {} : { query }),
    }),
  fetchBlobUrl,
};
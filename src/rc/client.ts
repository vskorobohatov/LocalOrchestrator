import type { OrchestratorConfig } from "../config.js";

export interface RcServiceStatus {
  id: string;
  status: string;
  ready?: boolean;
}

/** Thin client for the RemoteControl dashboard API - the orchestrator's control plane. */
export class RcClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(config: OrchestratorConfig) {
    this.baseUrl = config.rc.url.replace(/\/+$/, "");
    this.token = config.rc.token;
    this.timeoutMs = config.rc.start_timeout_seconds * 1000;
  }

  private async request<T>(method: string, route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`RC API ${method} ${route} -> ${response.status}: ${text.slice(0, 300)}`);
    }
    return (text.length > 0 ? JSON.parse(text) : {}) as T;
  }

  /** All services with their current status; used to reconcile before every job. */
  async listServices(): Promise<RcServiceStatus[]> {
    const data = await this.request<{ services?: RcServiceStatus[] } | RcServiceStatus[]>("GET", "/api/services");
    return Array.isArray(data) ? data : (data.services ?? []);
  }

  async getService(id: string): Promise<RcServiceStatus> {
    return this.request<RcServiceStatus>("GET", `/api/services/${encodeURIComponent(id)}`);
  }

  /**
   * Start a service, optionally setting field values (the strata card's model selector).
   * RC answers 202 while the health check is still pending and 200 once ready; both mean
   * "started", so we poll until the status leaves `starting`.
   */
  async startService(id: string, values?: Record<string, string>): Promise<void> {
    await this.request("POST", `/api/services/${encodeURIComponent(id)}/start`, values === undefined ? {} : { values });
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const service = await this.getService(id);
      if (service.status === "running" || service.status === "ready" || service.status === "external") return;
      if (service.status === "failed") throw new Error(`RC service ${id} failed to start`);
      if (Date.now() > deadline) throw new Error(`RC service ${id} did not become ready in time`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  /** Stop a service; RC answers 202 while draining and 200 once stopped. */
  async stopService(id: string): Promise<void> {
    await this.request("POST", `/api/services/${encodeURIComponent(id)}/stop`, {});
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const service = await this.getService(id);
      if (service.status === "stopped") return;
      if (Date.now() > deadline) throw new Error(`RC service ${id} did not stop in time`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  async isReachable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/api/health`, { signal: AbortSignal.timeout(3000) });
      return response.ok;
    } catch {
      return false;
    }
  }
}
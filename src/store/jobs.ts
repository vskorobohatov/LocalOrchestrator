import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type JobState = "queued" | "routing" | "acquiring" | "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  prompt: string;
  state: JobState;
  /** Human-readable phase for the GUI's progress chip. */
  phase: string;
  tool?: "image" | "text";
  workflow?: string;
  /** Strata profile that produced a text result. */
  model?: string;
  /** True when the default model escalated the job to the capable profile. */
  escalated?: boolean;
  resultText?: string;
  resultImages?: Array<{ file: string; url: string }>;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  prompt TEXT NOT NULL,
  state TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT '',
  tool TEXT,
  workflow TEXT,
  model TEXT,
  escalated INTEGER,
  result_text TEXT,
  result_images TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
`;

export class JobStore {
  private readonly db: Database.Database;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(path.join(dataDir, "orchestrator.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    // Migration for databases created before the model/escalated columns existed.
    for (const column of ["model TEXT", "escalated INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE jobs ADD COLUMN ${column}`);
      } catch {
        // Column already present.
      }
    }
  }

  create(prompt: string): Job {
    const job: Job = { id: randomUUID(), prompt, state: "queued", phase: "queued", createdAt: Date.now() };
    this.db
      .prepare("INSERT INTO jobs (id, prompt, state, phase, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(job.id, job.prompt, job.state, job.phase, job.createdAt);
    return job;
  }

  update(id: string, patch: Partial<Pick<Job, "state" | "phase" | "tool" | "workflow" | "model" | "escalated" | "resultText" | "resultImages" | "error" | "startedAt" | "finishedAt">>): void {
    const current = this.get(id);
    if (current === undefined) return;
    const merged = { ...current, ...patch };
    this.db
      .prepare(`UPDATE jobs SET state = ?, phase = ?, tool = ?, workflow = ?, model = ?, escalated = ?, result_text = ?, result_images = ?, error = ?, started_at = ?, finished_at = ? WHERE id = ?`)
      .run(merged.state, merged.phase, merged.tool ?? null, merged.workflow ?? null, merged.model ?? null, merged.escalated === undefined ? null : (merged.escalated ? 1 : 0), merged.resultText ?? null, merged.resultImages === undefined ? null : JSON.stringify(merged.resultImages), merged.error ?? null, merged.startedAt ?? null, merged.finishedAt ?? null, id);
  }

  get(id: string): Job | undefined {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row === undefined ? undefined : this.toJob(row);
  }

  list(limit = 50): Job[] {
    const rows = this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => this.toJob(row));
  }

  /** Jobs that were in flight when the process died - mark them failed on startup. */
  recoverInterrupted(): void {
    this.db
      .prepare("UPDATE jobs SET state = 'failed', phase = 'interrupted by restart', error = 'orchestrator restarted while the job was running', finished_at = ? WHERE state IN ('queued','routing','acquiring','running')")
      .run(Date.now());
  }

  close(): void {
    this.db.close();
  }

  private toJob(row: Record<string, unknown>): Job {
    const images = row["result_images"];
    return {
      id: String(row["id"]),
      prompt: String(row["prompt"]),
      state: String(row["state"]) as JobState,
      phase: String(row["phase"] ?? ""),
      ...(row["tool"] === "image" || row["tool"] === "text" ? { tool: row["tool"] } : {}),
      ...(typeof row["workflow"] === "string" ? { workflow: row["workflow"] } : {}),
      ...(typeof row["model"] === "string" ? { model: row["model"] } : {}),
      ...(row["escalated"] === 0 || row["escalated"] === 1 ? { escalated: row["escalated"] === 1 } : {}),
      ...(typeof row["result_text"] === "string" ? { resultText: row["result_text"] } : {}),
      ...(typeof images === "string" ? { resultImages: JSON.parse(images) as Job["resultImages"] } : {}),
      ...(typeof row["error"] === "string" ? { error: row["error"] } : {}),
      createdAt: Number(row["created_at"]),
      ...(row["started_at"] !== null && row["started_at"] !== undefined ? { startedAt: Number(row["started_at"]) } : {}),
      ...(row["finished_at"] !== null && row["finished_at"] !== undefined ? { finishedAt: Number(row["finished_at"]) } : {}),
    };
  }
}
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Attachment } from "./conversations.js";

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
  /** User id of the submitter; absent for legacy admin/API jobs. */
  ownerId?: string;
  /** Conversation this job answers, when submitted from the GUI chat. */
  conversationId?: string;
  /** The user message this job answers - excluded from its own history context. */
  userMessageId?: string;
  /** Image attachments resolved at submit time. */
  attachments?: Attachment[];
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export interface CreateJobInput {
  prompt: string;
  ownerId?: string;
  conversationId?: string;
  userMessageId?: string;
  attachments?: Attachment[];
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
    // Migrations for databases created before these columns existed.
    for (const column of ["model TEXT", "escalated INTEGER", "owner_id TEXT", "conversation_id TEXT", "user_message_id TEXT", "attachments TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE jobs ADD COLUMN ${column}`);
      } catch {
        // Column already present.
      }
    }
  }

  create(input: CreateJobInput | string): Job {
    const normalized: CreateJobInput = typeof input === "string" ? { prompt: input } : input;
    const job: Job = {
      id: randomUUID(),
      prompt: normalized.prompt,
      state: "queued",
      phase: "queued",
      ...(normalized.ownerId === undefined ? {} : { ownerId: normalized.ownerId }),
      ...(normalized.conversationId === undefined ? {} : { conversationId: normalized.conversationId }),
      ...(normalized.userMessageId === undefined ? {} : { userMessageId: normalized.userMessageId }),
      ...(normalized.attachments === undefined || normalized.attachments.length === 0 ? {} : { attachments: normalized.attachments }),
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        "INSERT INTO jobs (id, prompt, state, phase, owner_id, conversation_id, user_message_id, attachments, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        job.id,
        job.prompt,
        job.state,
        job.phase,
        job.ownerId ?? null,
        job.conversationId ?? null,
        job.userMessageId ?? null,
        job.attachments === undefined ? null : JSON.stringify(job.attachments),
        job.createdAt,
      );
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
    let attachments: Attachment[] | undefined;
    if (typeof row["attachments"] === "string") {
      try {
        const parsed = JSON.parse(row["attachments"]) as Attachment[];
        if (Array.isArray(parsed) && parsed.length > 0) attachments = parsed;
      } catch {
        attachments = undefined;
      }
    }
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
      ...(typeof row["owner_id"] === "string" ? { ownerId: row["owner_id"] } : {}),
      ...(typeof row["conversation_id"] === "string" ? { conversationId: row["conversation_id"] } : {}),
      ...(typeof row["user_message_id"] === "string" ? { userMessageId: row["user_message_id"] } : {}),
      ...(attachments === undefined ? {} : { attachments }),
      createdAt: Number(row["created_at"]),
      ...(row["started_at"] !== null && row["started_at"] !== undefined ? { startedAt: Number(row["started_at"]) } : {}),
      ...(row["finished_at"] !== null && row["finished_at"] !== undefined ? { finishedAt: Number(row["finished_at"]) } : {}),
    };
  }
}
import Database from "better-sqlite3";
import { mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** An image attachment referenced by a message; bytes live on disk under data/uploads. */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
}

export type MessageRole = "user" | "assistant";
export type MessageState = "pending" | "done" | "failed" | "cancelled";

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  text: string;
  attachments: Attachment[];
  /** Generated images for assistant messages (artifact refs, same shape as job results). */
  images?: Array<{ file: string; url: string }>;
  jobId?: string;
  state: MessageState;
  error?: string;
  createdAt: number;
}

export interface Upload {
  id: string;
  ownerId: string;
  name: string;
  mime: string;
  bytes: number;
  /** Path relative to the uploads root: <ownerId>/<id><ext>. */
  relPath: string;
  createdAt: number;
}

/** Only these image types are ever stored; the extension always derives from the mime. */
export const UPLOAD_MIMES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'New chat',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  attachments TEXT,
  images TEXT,
  job_id TEXT,
  state TEXT NOT NULL DEFAULT 'done',
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  rel_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_uploads_owner ON uploads(owner_id);
`;

/** Conversations, messages and image uploads - all rows are owned by a user id. */
export class ConversationStore {
  private readonly db: Database.Database;
  private readonly uploadsRoot: string;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(path.join(dataDir, "orchestrator.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    this.uploadsRoot = path.join(dataDir, "uploads");
    mkdirSync(this.uploadsRoot, { recursive: true });
    this.recoverInterrupted();
  }

  // ---- conversations -------------------------------------------------------------

  createConversation(ownerId: string, title?: string): Conversation {
    const conversation: Conversation = {
      id: randomUUID(),
      ownerId,
      title: title !== undefined && title.trim().length > 0 ? title.trim().slice(0, 120) : "New chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.db
      .prepare("INSERT INTO conversations (id, owner_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(conversation.id, conversation.ownerId, conversation.title, conversation.createdAt, conversation.updatedAt);
    return conversation;
  }

  /** ownerId null = admin view (everything); a user id sees only their own conversations. */
  listConversations(ownerId: string | null): Conversation[] {
    const rows =
      ownerId === null
        ? this.db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 500").all()
        : this.db.prepare("SELECT * FROM conversations WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 500").all(ownerId);
    return (rows as Array<Record<string, unknown>>).map((row) => this.toConversation(row));
  }

  getConversation(id: string): Conversation | undefined {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row === undefined ? undefined : this.toConversation(row);
  }

  renameConversation(id: string, title: string): boolean {
    const trimmed = title.trim().slice(0, 120);
    if (trimmed.length === 0) return false;
    this.db.prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?").run(trimmed, Date.now(), id);
    return true;
  }

  touchConversation(id: string): void {
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(Date.now(), id);
  }

  deleteConversation(id: string): void {
    const attachmentIds = this.attachmentIdsForConversation(id);
    this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
    this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    this.deleteUploadRows(attachmentIds);
  }

  /** Account deletion: every conversation, message and upload file of one user. */
  deleteForUser(ownerId: string): void {
    const conversations = this.listConversations(ownerId);
    for (const conversation of conversations) this.deleteConversation(conversation.id);
    this.deleteUploadRows(
      (this.db.prepare("SELECT id FROM uploads WHERE owner_id = ?").all(ownerId) as Array<Record<string, unknown>>).map((row) =>
        String(row["id"]),
      ),
    );
  }

  // ---- messages ------------------------------------------------------------------

  addMessage(
    conversationId: string,
    role: MessageRole,
    text: string,
    options: { attachments?: Attachment[]; jobId?: string; state?: MessageState } = {},
  ): Message {
    const message: Message = {
      id: randomUUID(),
      conversationId,
      role,
      text,
      attachments: options.attachments ?? [],
      jobId: options.jobId,
      state: options.state ?? "done",
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        "INSERT INTO messages (id, conversation_id, role, text, attachments, job_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        message.id,
        message.conversationId,
        message.role,
        message.text,
        JSON.stringify(message.attachments),
        message.jobId ?? null,
        message.state,
        message.createdAt,
      );
    this.touchConversation(conversationId);
    return message;
  }

  listMessages(conversationId: string): Message[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(conversationId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.toMessage(row));
  }

  getMessage(id: string): Message | undefined {
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row === undefined ? undefined : this.toMessage(row);
  }

  updateMessage(
    id: string,
    patch: { text?: string; state?: MessageState; error?: string; images?: Array<{ file: string; url: string }>; jobId?: string },
  ): void {
    const current = this.getMessage(id);
    if (current === undefined) return;
    const merged = {
      text: patch.text ?? current.text,
      state: patch.state ?? current.state,
      error: patch.error !== undefined ? patch.error : current.error,
      images: patch.images ?? current.images,
      jobId: patch.jobId ?? current.jobId,
    };
    this.db
      .prepare("UPDATE messages SET text = ?, state = ?, error = ?, images = ?, job_id = ? WHERE id = ?")
      .run(
        merged.text,
        merged.state,
        merged.error ?? null,
        merged.images === undefined ? null : JSON.stringify(merged.images),
        merged.jobId ?? null,
        id,
      );
    this.touchConversation(current.conversationId);
  }

  /** Assistant messages left pending by a crash die with the job that owned them. */
  recoverInterrupted(): void {
    this.db
      .prepare("UPDATE messages SET state = 'failed', error = 'orchestrator restarted while the job was running' WHERE state = 'pending'")
      .run();
  }

  // ---- uploads -------------------------------------------------------------------

  createUpload(ownerId: string, name: string, mime: string, data: Buffer): Upload {
    const ext = UPLOAD_MIMES[mime];
    if (ext === undefined) throw new Error(`unsupported mime type: ${mime}`);
    const id = randomUUID();
    const relPath = path.join(ownerId, `${id}${ext}`);
    const target = path.join(this.uploadsRoot, relPath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, data);
    const upload: Upload = {
      id,
      ownerId,
      name: path.basename(name).slice(0, 200) || `image${ext}`,
      mime,
      bytes: data.byteLength,
      relPath,
      createdAt: Date.now(),
    };
    this.db
      .prepare("INSERT INTO uploads (id, owner_id, name, mime, bytes, rel_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(upload.id, upload.ownerId, upload.name, upload.mime, upload.bytes, upload.relPath, upload.createdAt);
    return upload;
  }

  getUpload(id: string): Upload | undefined {
    const row = this.db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      id: String(row["id"]),
      ownerId: String(row["owner_id"]),
      name: String(row["name"]),
      mime: String(row["mime"]),
      bytes: Number(row["bytes"]),
      relPath: String(row["rel_path"]),
      createdAt: Number(row["created_at"]),
    };
  }

  /** Absolute path of an upload, guaranteed inside the uploads root. */
  uploadPath(upload: Upload): string {
    const resolved = path.resolve(this.uploadsRoot, upload.relPath);
    if (!resolved.startsWith(path.resolve(this.uploadsRoot) + path.sep)) {
      throw new Error("upload path escaped the uploads root");
    }
    return resolved;
  }

  readUpload(upload: Upload): Buffer {
    return readFileSync(this.uploadPath(upload));
  }

  uploadExists(upload: Upload): boolean {
    return existsSync(this.uploadPath(upload));
  }

  deleteUpload(id: string): boolean {
    return this.deleteUploadRows([id]);
  }

  private deleteUploadRows(ids: string[]): boolean {
    let deleted = false;
    for (const id of ids) {
      const upload = this.getUpload(id);
      if (upload === undefined) continue;
      try {
        rmSync(this.uploadPath(upload), { force: true });
      } catch {
        // A missing file must not block the row cleanup.
      }
      this.db.prepare("DELETE FROM uploads WHERE id = ?").run(id);
      deleted = true;
    }
    return deleted;
  }

  private attachmentIdsForConversation(conversationId: string): string[] {
    const rows = this.db.prepare("SELECT attachments FROM messages WHERE conversation_id = ?").all(conversationId) as Array<
      Record<string, unknown>
    >;
    const ids: string[] = [];
    for (const row of rows) {
      const raw = row["attachments"];
      if (typeof raw !== "string") continue;
      try {
        for (const item of JSON.parse(raw) as Attachment[]) {
          if (typeof item.id === "string") ids.push(item.id);
        }
      } catch {
        // Corrupt attachments JSON: skip, the rows still get deleted.
      }
    }
    return ids;
  }

  // ---- row mapping ----------------------------------------------------------------

  private toConversation(row: Record<string, unknown>): Conversation {
    return {
      id: String(row["id"]),
      ownerId: String(row["owner_id"]),
      title: String(row["title"]),
      createdAt: Number(row["created_at"]),
      updatedAt: Number(row["updated_at"]),
    };
  }

  private toMessage(row: Record<string, unknown>): Message {
    let attachments: Attachment[] = [];
    if (typeof row["attachments"] === "string") {
      try {
        const parsed = JSON.parse(row["attachments"]) as Attachment[];
        if (Array.isArray(parsed)) attachments = parsed;
      } catch {
        attachments = [];
      }
    }
    let images: Array<{ file: string; url: string }> | undefined;
    if (typeof row["images"] === "string") {
      try {
        const parsed = JSON.parse(row["images"]) as Array<{ file: string; url: string }>;
        if (Array.isArray(parsed) && parsed.length > 0) images = parsed;
      } catch {
        images = undefined;
      }
    }
    const state = String(row["state"]);
    return {
      id: String(row["id"]),
      conversationId: String(row["conversation_id"]),
      role: row["role"] === "user" ? "user" : "assistant",
      text: String(row["text"] ?? ""),
      attachments,
      ...(images === undefined ? {} : { images }),
      ...(typeof row["job_id"] === "string" ? { jobId: row["job_id"] } : {}),
      state: state === "pending" || state === "failed" || state === "cancelled" ? state : "done",
      ...(typeof row["error"] === "string" ? { error: row["error"] } : {}),
      createdAt: Number(row["created_at"]),
    };
  }

  close(): void {
    this.db.close();
  }
}
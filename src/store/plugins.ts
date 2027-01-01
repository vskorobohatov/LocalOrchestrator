import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS plugins (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER,
  PRIMARY KEY (user_id, id)
);
`;

/** The owner bucket for jobs submitted with the operator token instead of a session. */
export const OPERATOR_PLUGIN_OWNER = "operator";

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return columns.some((entry) => entry.name === column);
}

/** Plugin enable/disable state per user, so one account's choice never affects another. */
export class PluginStore {
  private readonly db: Database.Database;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(path.join(dataDir, "orchestrator.db"));
    this.db.pragma("journal_mode = WAL");
    this.migrateLegacySchema();
    this.db.exec(SCHEMA);
  }

  /**
   * Builds keyed the table by plugin id alone. Rebuild it with a user_id column and
   * carry any existing rows into the operator bucket, so an upgrade keeps its choice.
   */
  private migrateLegacySchema(): void {
    const exists = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'plugins'").get();
    if (exists === undefined || hasColumn(this.db, "plugins", "user_id")) return;

    this.db.exec("ALTER TABLE plugins RENAME TO plugins_legacy");
    this.db.exec(SCHEMA);
    const legacy = this.db.prepare("SELECT id, enabled, updated_at FROM plugins_legacy").all() as Array<{
      id: string;
      enabled: number;
      updated_at: number | null;
    }>;
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO plugins (user_id, id, enabled, updated_at) VALUES (?, ?, ?, ?)",
    );
    for (const row of legacy) insert.run(OPERATOR_PLUGIN_OWNER, row.id, row.enabled, row.updated_at);
    this.db.exec("DROP TABLE plugins_legacy");
  }

  isEnabled(userId: string, id: string): boolean {
    const row = this.db
      .prepare("SELECT enabled FROM plugins WHERE user_id = ? AND id = ?")
      .get(userId, id) as { enabled?: number } | undefined;
    return row?.enabled === 1;
  }

  setEnabled(userId: string, id: string, enabled: boolean): boolean {
    this.db
      .prepare(
        "INSERT INTO plugins (user_id, id, enabled, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
      )
      .run(userId, id, enabled ? 1 : 0, Date.now());
    return enabled;
  }

  close(): void {
    this.db.close();
  }
}
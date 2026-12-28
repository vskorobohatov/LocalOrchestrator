import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with native scrypt - no dependency needed on Node >= 22.
 * The stored format is algorithm-tagged (`scrypt$N$r$p$salt$hash`) so the
 * parameters can be rotated later without ambiguity.
 */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const MAXMEM = 64 * 1024 * 1024; // must stay above 128 * N * r

export interface User {
  id: string;
  username: string;
  /** Never serialize this into an API response - routes build their own user payloads. */
  passwordHash: string;
  createdAt: number;
}

export interface SessionUser {
  userId: string;
  username: string;
}

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, derived) => (error === null ? resolve(derived) : reject(error)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: MAXMEM });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6) return false;
  const [tag, n, r, p, saltHex, hashHex] = parts;
  if (tag !== "scrypt" || n === undefined || r === undefined || p === undefined || saltHex === undefined || hashHex === undefined) {
    return false;
  }
  const expected = Buffer.from(hashHex, "hex");
  if (expected.length === 0) return false;
  try {
    const key = await scryptAsync(password, Buffer.from(saltHex, "hex"), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: MAXMEM,
    });
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;

/** Users and login sessions, kept in the same SQLite file as the job store. */
export class UserStore {
  private readonly db: Database.Database;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new Database(path.join(dataDir, "orchestrator.db"));
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    this.purgeExpired();
  }

  private hashToken(token: string): string {
    // Sessions are stored hashed: a database leak must not yield usable tokens.
    return createHash("sha256").update(token).digest("hex");
  }

  countUsers(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  createUser(username: string, passwordHash: string): User {
    const user: User = { id: randomUUID(), username, passwordHash, createdAt: Date.now() };
    this.db
      .prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(user.id, user.username, user.passwordHash, user.createdAt);
    return user;
  }

  findByUsername(username: string): User | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE username = ?").get(username) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      id: String(row["id"]),
      username: String(row["username"]),
      passwordHash: String(row["password_hash"]),
      createdAt: Number(row["created_at"]),
    };
  }

  updatePassword(userId: string, passwordHash: string): void {
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
  }

  /** Mints a session; the raw token is returned exactly once and never stored. */
  createSession(userId: string, ttlMs: number): { token: string; expiresAt: number } {
    const token = randomBytes(32).toString("hex");
    const now = Date.now();
    this.db
      .prepare("INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(randomUUID(), this.hashToken(token), userId, now, now + ttlMs);
    return { token, expiresAt: now + ttlMs };
  }

  /** Resolves a session token, dropping it in place once expired; expiry rolls forward on use. */
  resolveSession(token: string): SessionUser | undefined {
    if (token.length === 0) return undefined;
    const row = this.db
      .prepare(
        "SELECT s.created_at, s.expires_at, s.user_id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
      )
      .get(this.hashToken(token)) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    const expiresAt = Number(row["expires_at"]);
    if (expiresAt < Date.now()) {
      this.deleteSession(token);
      return undefined;
    }
    // Rolling expiry: extend only once the session is past 75% of its life, so the
    // common case (an active session) does not write on every API request.
    const lifetime = expiresAt - Number(row["created_at"]);
    if (expiresAt - Date.now() < lifetime * 0.25) {
      this.db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(Date.now() + lifetime, this.hashToken(token));
    }
    return { userId: String(row["user_id"]), username: String(row["username"]) };
  }

  deleteSession(token: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(this.hashToken(token));
  }

  /** Removes every session of a user except the one presented (password change keeps the current device). */
  deleteOtherSessions(userId: string, keepToken: string): void {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, this.hashToken(keepToken));
  }

  deleteUser(userId: string): void {
    // Sessions are removed explicitly instead of relying on FK cascades, which SQLite
    // only enforces with the foreign_keys pragma enabled per connection.
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  }

  purgeExpired(): void {
    this.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  }

  close(): void {
    this.db.close();
  }
}
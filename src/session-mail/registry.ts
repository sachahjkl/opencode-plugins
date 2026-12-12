import { Database } from "bun:sqlite"
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { isName } from "./address.ts"

export interface Entry {
  name: string
  sessionID: string
}

export interface Letter {
  id: string
  sender: string
  recipient: string
  body: string
  kind: "message" | "question" | "answer" | "announcement"
  parent: string | null
  expires: number | null
  created: number
}

type ClaimResult = { status: "claimed"; released?: string } | { status: "taken"; by: string }

export class Registry {
  private constructor(private readonly db: Database) {}

  static async open(
    directory = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "opencode", "session-mail"),
  ) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const db = new Database(join(directory, "mail.sqlite"), { create: true, strict: true })
    db.exec(`
      PRAGMA busy_timeout = 1000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS names(name TEXT PRIMARY KEY, sessionID TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS mail(
        id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL,
        kind TEXT NOT NULL, parent TEXT, expires INTEGER, created INTEGER NOT NULL, accepted INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS sent ON mail(sender, created);
      CREATE INDEX IF NOT EXISTS received ON mail(recipient, created);
      CREATE UNIQUE INDEX IF NOT EXISTS answer ON mail(parent) WHERE kind = 'answer';
    `)
    return new Registry(db)
  }

  close() {
    this.db.close()
  }

  resolve(name: string) {
    return this.db.query<Entry, [string]>("SELECT * FROM names WHERE name=?").get(name)?.sessionID
  }

  nameOf(sessionID: string) {
    return this.db.query<Entry, [string]>("SELECT * FROM names WHERE sessionID=?").get(sessionID)?.name
  }

  list() {
    return this.db.query<Entry, []>("SELECT * FROM names ORDER BY name").all()
  }

  remove(name: string, owner: string) {
    this.db.run("DELETE FROM names WHERE name=? AND sessionID=?", [name, owner])
  }

  async claim(name: string, sessionID: string, isLive: (id: string) => Promise<boolean>): Promise<ClaimResult> {
    if (!isName(name)) throw new Error(`invalid name "${name}"`)
    const holder = this.resolve(name)
    if (holder && holder !== sessionID && (await isLive(holder))) return { status: "taken", by: holder }
    return this.db
      .transaction((): ClaimResult => {
        const current = this.resolve(name)
        if (current === sessionID) return { status: "claimed" }
        if (current && current !== holder) return { status: "taken", by: current }
        const previous = this.nameOf(sessionID)
        if (current) this.remove(name, current)
        if (previous) this.remove(previous, sessionID)
        this.db.run("INSERT INTO names VALUES (?,?)", [name, sessionID])
        return previous ? { status: "claimed", released: previous } : { status: "claimed" }
      })
      .immediate()
  }

  original(id: string, recipient: string) {
    const letter = this.db
      .query<Letter, [string, string]>("SELECT * FROM mail WHERE id=? AND recipient=?")
      .get(id, recipient)
    if (!letter) throw new Error("no such incoming message")
    if (letter.kind === "announcement") throw new Error("announcements need no reply")
    return letter
  }

  reserve(letter: Letter, limit: number, windowMs: number) {
    this.db
      .transaction(() => {
        const { id, sender, recipient, body, kind, parent, expires, created } = letter
        if (sender === recipient) throw new Error("a session cannot send a message to itself")
        if (parent) {
          const original = this.original(parent, sender)
          if (original.sender !== recipient) throw new Error("wrong reply address")
          if (original.expires !== null && created >= original.expires) throw new Error("question expired")
          if (this.db.query("SELECT 1 FROM mail WHERE parent=? AND kind='answer'").get(parent))
            throw new Error("question already answered or reply in progress")
        }
        const count = this.db
          .query<{ n: number }, [string, number]>("SELECT count(*) n FROM mail WHERE sender=? AND created>?")
          .get(sender, created - windowMs)
        if (count && count.n >= limit) throw new Error(`limit of ${limit} messages per window reached`)
        this.db.run("INSERT INTO mail(id,sender,recipient,body,kind,parent,expires,created) VALUES(?,?,?,?,?,?,?,?)", [
          id,
          sender,
          recipient,
          body,
          kind,
          parent,
          expires,
          created,
        ])
      })
      .immediate()
  }

  accept(id: string) {
    this.db.run("UPDATE mail SET accepted=1 WHERE id=?", [id])
  }

  reject(id: string) {
    this.db.run("DELETE FROM mail WHERE id=? AND accepted=0 AND NOT EXISTS (SELECT 1 FROM mail WHERE parent=?)", [
      id,
      id,
    ])
  }

  pending(now = Date.now()) {
    return new Map(
      this.db
        .query<{ recipient: string; n: number }, [number]>(`
      SELECT recipient,count(*) n FROM mail m WHERE kind='question' AND accepted=1
      AND (expires IS NULL OR expires>?) AND NOT EXISTS (SELECT 1 FROM mail WHERE parent=m.id AND kind='answer' AND accepted=1)
      GROUP BY recipient`)
        .all(now)
        .map((row) => [row.recipient, row.n]),
    )
  }

  inbox(sessionID: string, pending = false, before?: string, now = Date.now()) {
    return this.db
      .query<Letter & { state: string }, [number, string, string, string | null, number]>(`
      WITH letters AS (
        SELECT rowid AS position, *, CASE
          WHEN accepted=0 THEN 'unconfirmed'
          WHEN kind!='question' THEN 'accepted'
          WHEN EXISTS (SELECT 1 FROM mail WHERE parent=m.id AND kind='answer' AND accepted=1) THEN 'answered'
          WHEN expires<=? THEN 'expired'
          ELSE 'pending' END AS state
        FROM mail m WHERE sender=? OR recipient=?
      )
      SELECT * FROM letters WHERE position < COALESCE((SELECT rowid FROM mail WHERE id=?),9223372036854775807)
        AND (?=0 OR state='pending') ORDER BY position DESC LIMIT 50
    `)
      .all(now, sessionID, sessionID, before ?? null, Number(pending))
  }
}

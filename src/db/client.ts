import 'server-only';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';

function getDbPath(): string {
  return process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
}

let sqliteInstance: Database.Database | null = null;
let drizzleInstance: ReturnType<typeof drizzle<typeof schema>> | null = null;

function ensureDataDir(dbPath: string) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

/**
 * Create a new database file as owner-only (0600) before SQLite opens it. SQLite gives the
 * -wal and -shm files the same permissions as the main file. An existing file keeps its mode,
 * so an operator's deliberate setup is not changed under them. No-op on Windows (no POSIX modes).
 */
function ensurePrivateDbFile(dbPath: string) {
  if (process.platform === 'win32' || dbPath === ':memory:' || fs.existsSync(dbPath)) return;
  let fd: number;
  try {
    fd = fs.openSync(dbPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return; // another process created it first
    throw e;
  }
  try {
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
}

/** Idempotent DDL + seed (no drizzle-kit required at runtime). */
function runBootstrap(sqlite: Database.Database) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS attendees (
      id TEXT PRIMARY KEY NOT NULL,
      first_name TEXT NOT NULL,
      last_name TEXT,
      email TEXT UNIQUE,
      is_anonymous INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_attendees_email ON attendees(email);
    CREATE INDEX IF NOT EXISTS idx_attendees_created_at ON attendees(created_at);

    CREATE TABLE IF NOT EXISTS harness_profiles (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      purpose TEXT NOT NULL,
      question_strategy TEXT NOT NULL,
      risk_posture TEXT NOT NULL,
      preferred_clarification_modes TEXT NOT NULL DEFAULT '[]',
      output_style TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_harness_profiles_name ON harness_profiles(name);
    CREATE INDEX IF NOT EXISTS idx_harness_profiles_is_default ON harness_profiles(is_default);

    CREATE TABLE IF NOT EXISTS survey_responses (
      id TEXT PRIMARY KEY NOT NULL,
      attendee_id TEXT NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
      session_type TEXT NOT NULL DEFAULT 'profile',
      questionnaire_version TEXT NOT NULL DEFAULT 'v1',
      tenure_years INTEGER,
      learning_style TEXT,
      shaped_by TEXT,
      peak_performance TEXT,
      motivation TEXT,
      unique_quality TEXT,
      harness_profile_id TEXT REFERENCES harness_profiles(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      moderated_at TEXT,
      test_data INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_survey_responses_attendee_id ON survey_responses(attendee_id);
    CREATE INDEX IF NOT EXISTS idx_survey_responses_created_at ON survey_responses(created_at);

    CREATE TABLE IF NOT EXISTS survey_response_intent_categories (
      id TEXT PRIMARY KEY NOT NULL,
      response_id TEXT NOT NULL REFERENCES survey_responses(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(response_id, category)
    );
    CREATE INDEX IF NOT EXISTS idx_survey_response_intent_categories_response_id ON survey_response_intent_categories(response_id);
    CREATE INDEX IF NOT EXISTS idx_survey_response_intent_categories_category ON survey_response_intent_categories(category);

    CREATE TABLE IF NOT EXISTS peak_performance_definitions (
      id TEXT PRIMARY KEY NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(type, title)
    );
    CREATE INDEX IF NOT EXISTS idx_peak_performance_definitions_type ON peak_performance_definitions(type);

    CREATE TABLE IF NOT EXISTS moderation (
      id TEXT PRIMARY KEY NOT NULL,
      response_id TEXT NOT NULL REFERENCES survey_responses(id) ON DELETE CASCADE,
      field_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      moderator_id TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(response_id, field_name)
    );
    CREATE INDEX IF NOT EXISTS idx_moderation_response_id ON moderation(response_id);
    CREATE INDEX IF NOT EXISTS idx_moderation_status ON moderation(status);

    CREATE TABLE IF NOT EXISTS alignment_context_items (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      tags TEXT NOT NULL DEFAULT '[]',
      priority INTEGER,
      status TEXT NOT NULL DEFAULT 'draft',
      linked_node_id TEXT,
      attendee_id TEXT REFERENCES attendees(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alignment_context_items_status ON alignment_context_items(status);
    CREATE INDEX IF NOT EXISTS idx_alignment_context_items_created_at ON alignment_context_items(created_at DESC);

    CREATE TABLE IF NOT EXISTS clarification_requests (
      id TEXT PRIMARY KEY NOT NULL,
      question_spec TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      resolution TEXT,
      agent_metadata TEXT NOT NULL DEFAULT '{}',
      linked_node_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_clarification_requests_status ON clarification_requests(status);
    CREATE INDEX IF NOT EXISTS idx_clarification_requests_created_at ON clarification_requests(created_at DESC);

    CREATE TABLE IF NOT EXISTS study_decks (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_study_decks_created_at ON study_decks(created_at DESC);

    CREATE TABLE IF NOT EXISTS study_cards (
      id TEXT PRIMARY KEY NOT NULL,
      deck_id TEXT NOT NULL REFERENCES study_decks(id) ON DELETE CASCADE,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      source_url TEXT,
      repo_path TEXT,
      alignment_context_item_id TEXT REFERENCES alignment_context_items(id) ON DELETE SET NULL,
      ease REAL NOT NULL DEFAULT 2.5,
      interval_days INTEGER NOT NULL DEFAULT 0,
      repetitions INTEGER NOT NULL DEFAULT 0,
      due_at TEXT NOT NULL,
      last_reviewed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_study_cards_deck_id ON study_cards(deck_id);
    CREATE INDEX IF NOT EXISTS idx_study_cards_due_at ON study_cards(due_at);

    CREATE TABLE IF NOT EXISTS study_reviews (
      id TEXT PRIMARY KEY NOT NULL,
      card_id TEXT NOT NULL REFERENCES study_cards(id) ON DELETE CASCADE,
      rating TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      ease_after REAL NOT NULL,
      interval_days_after INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_study_reviews_card_id ON study_reviews(card_id);
    CREATE INDEX IF NOT EXISTS idx_study_reviews_reviewed_at ON study_reviews(reviewed_at DESC);

    CREATE TABLE IF NOT EXISTS operator_probe_runs (
      id TEXT PRIMARY KEY NOT NULL,
      created_at TEXT NOT NULL,
      probe_type TEXT NOT NULL,
      target_host TEXT NOT NULL,
      runner_id TEXT NOT NULL,
      runner_type TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      raw_blob TEXT,
      ingest_via TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_operator_probe_runs_created_at ON operator_probe_runs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_operator_probe_runs_expires_at ON operator_probe_runs(expires_at);
    CREATE INDEX IF NOT EXISTS idx_operator_probe_runs_target_host ON operator_probe_runs(target_host);

    -- Team status (schema_version 1): append-only. The triggers make UPDATE and DELETE fail at
    -- the storage layer, so no code path can rewrite or drop history. Current state per agent is
    -- the row with the highest seq for that agent_id.
    CREATE TABLE IF NOT EXISTS team_status_records (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL,
      agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      topic TEXT,
      task TEXT,
      state TEXT,
      blocker TEXT,
      waiting_flag INTEGER,
      waiting_ask TEXT,
      last_activity_at TEXT,
      source TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_status_records_agent_seq ON team_status_records(agent_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_team_status_records_received ON team_status_records(received_at, seq);
    CREATE INDEX IF NOT EXISTS idx_team_status_records_agent_received ON team_status_records(agent_id, received_at, seq);
    CREATE TRIGGER IF NOT EXISTS team_status_records_no_update
      BEFORE UPDATE ON team_status_records
      BEGIN SELECT RAISE(ABORT, 'team_status_records is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS team_status_records_no_delete
      BEFORE DELETE ON team_status_records
      BEGIN SELECT RAISE(ABORT, 'team_status_records is append-only'); END;
    -- REPLACE / INSERT OR REPLACE resolve a conflict by deleting the old row, which does not fire
    -- the DELETE trigger unless recursive_triggers is on. Refuse any insert that would collide.
    CREATE TRIGGER IF NOT EXISTS team_status_records_no_replace
      BEFORE INSERT ON team_status_records
      WHEN EXISTS (SELECT 1 FROM team_status_records WHERE id = NEW.id OR seq = NEW.seq)
      BEGIN SELECT RAISE(ABORT, 'team_status_records is append-only'); END;

    -- Team handoffs (piece 3, schema_version 1): append-only metadata about one agent passing
    -- work to another. Same protection as team_status_records: UPDATE, DELETE and any insert
    -- that would collide with an existing id or seq (REPLACE) abort.
    CREATE TABLE IF NOT EXISTS team_handoff_records (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL,
      from_agent_id TEXT NOT NULL,
      to_agent_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT,
      occurred_at TEXT NOT NULL,
      source TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_handoff_records_edge
      ON team_handoff_records(from_agent_id, to_agent_id, kind);
    CREATE TRIGGER IF NOT EXISTS team_handoff_records_no_update
      BEFORE UPDATE ON team_handoff_records
      BEGIN SELECT RAISE(ABORT, 'team_handoff_records is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS team_handoff_records_no_delete
      BEFORE DELETE ON team_handoff_records
      BEGIN SELECT RAISE(ABORT, 'team_handoff_records is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS team_handoff_records_no_replace
      BEFORE INSERT ON team_handoff_records
      WHEN EXISTS (SELECT 1 FROM team_handoff_records WHERE id = NEW.id OR seq = NEW.seq)
      BEGIN SELECT RAISE(ABORT, 'team_handoff_records is append-only'); END;
    -- Bot profiles (schema_version 1): append-only profile layer keyed by team agent_id.
    -- The only permitted deletion is the 90-day retention prune.
    CREATE TABLE IF NOT EXISTS bot_profile_records (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      schema_version INTEGER NOT NULL,
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      lane TEXT NOT NULL,
      current_work TEXT,
      active_routines_count INTEGER,
      open_prs_json TEXT NOT NULL DEFAULT '[]',
      pending_approvals_json TEXT NOT NULL DEFAULT '[]',
      recent_trophies_json TEXT NOT NULL DEFAULT '[]',
      skills_json TEXT NOT NULL DEFAULT '[]',
      handoff_targets_json TEXT NOT NULL DEFAULT '[]',
      usage_hint_json TEXT,
      sprite_ref TEXT,
      provenance TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
      last_seen_at TEXT,
      heartbeat_id TEXT,
      payload_hash TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_profile_records_bot_seq ON bot_profile_records(bot_id, seq DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_profile_records_received ON bot_profile_records(received_at);
    CREATE INDEX IF NOT EXISTS idx_bot_profile_records_received_seq ON bot_profile_records(received_at, seq);
    CREATE INDEX IF NOT EXISTS idx_bot_profile_records_bot_received ON bot_profile_records(bot_id, received_at, seq);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bot_profile_records_heartbeat
      ON bot_profile_records(bot_id, heartbeat_id) WHERE heartbeat_id IS NOT NULL;
    -- Exists only inside a retention transaction; holds the cutoff for that prune.
    CREATE TABLE IF NOT EXISTS bot_profile_retention_guard (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      cutoff TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS bot_profile_records_no_update
      BEFORE UPDATE ON bot_profile_records
      BEGIN SELECT RAISE(ABORT, 'bot_profile_records is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS bot_profile_records_no_delete
      BEFORE DELETE ON bot_profile_records
      WHEN NOT EXISTS (
        SELECT 1 FROM bot_profile_retention_guard
        WHERE id = 1 AND OLD.received_at < cutoff
      )
      BEGIN SELECT RAISE(ABORT, 'bot_profile_records is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS bot_profile_records_no_replace
      BEFORE INSERT ON bot_profile_records
      WHEN EXISTS (
        SELECT 1 FROM bot_profile_records
        WHERE id = NEW.id OR seq = NEW.seq
           OR (NEW.heartbeat_id IS NOT NULL AND bot_id = NEW.bot_id AND heartbeat_id = NEW.heartbeat_id)
      )
      BEGIN SELECT RAISE(ABORT, 'bot_profile_records is append-only'); END;
  `);

  // Personal classification outlives profile retention. Only the local operator CLI clears it.
  sqlite.transaction(() => {
    const exists = sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_personal_classifications'")
      .get();
    if (!exists) {
      sqlite.exec(`
        CREATE TABLE bot_personal_classifications (
          bot_id TEXT PRIMARY KEY NOT NULL
        );
        INSERT OR IGNORE INTO bot_personal_classifications (bot_id)
          SELECT DISTINCT bot_id FROM bot_profile_records WHERE lane = 'personal';
      `);
    }
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS bot_profile_records_personal_guard
        BEFORE INSERT ON bot_profile_records
        WHEN NEW.visibility = 'public' AND (
          NEW.lane = 'personal' OR EXISTS (
            SELECT 1 FROM bot_personal_classifications WHERE bot_id = NEW.bot_id
          )
        )
        BEGIN SELECT RAISE(ABORT, 'personal_lane_locked'); END;
      CREATE TRIGGER IF NOT EXISTS bot_profile_records_personal_mark
        AFTER INSERT ON bot_profile_records
        WHEN NEW.lane = 'personal'
        BEGIN
          INSERT OR IGNORE INTO bot_personal_classifications (bot_id) VALUES (NEW.bot_id);
        END;
    `);
  }).immediate();

  // Replace the original trigger so existing databases also reject the newer reserved route names.
  sqlite.transaction(() => {
    const trigger = sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'bot_profile_records_reserved_id'")
      .get() as { sql: string } | undefined;
    if (trigger && !trigger.sql.includes("'replay'")) {
      sqlite.exec('DROP TRIGGER bot_profile_records_reserved_id');
    }
    sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS bot_profile_records_reserved_id
        BEFORE INSERT ON bot_profile_records
        WHEN lower(NEW.bot_id) IN ('heartbeat', 'digest', 'replay')
        BEGIN SELECT RAISE(ABORT, 'reserved bot id'); END;
    `);
  }).immediate();

  const hasHarnessProfileColumn = sqlite
    .prepare(`SELECT 1 FROM pragma_table_info('survey_responses') WHERE name = 'harness_profile_id'`)
    .get();
  if (!hasHarnessProfileColumn) {
    sqlite.exec(`ALTER TABLE survey_responses ADD COLUMN harness_profile_id TEXT REFERENCES harness_profiles(id) ON DELETE SET NULL`);
  }
  const surveyColumns = sqlite
    .prepare(`PRAGMA table_info(survey_responses)`)
    .all() as { name: string }[];
  const surveyColumnSet = new Set(surveyColumns.map((c) => c.name));
  if (!surveyColumnSet.has('session_type')) {
    sqlite.exec(`ALTER TABLE survey_responses ADD COLUMN session_type TEXT NOT NULL DEFAULT 'profile';`);
  }
  if (!surveyColumnSet.has('questionnaire_version')) {
    sqlite.exec(`ALTER TABLE survey_responses ADD COLUMN questionnaire_version TEXT NOT NULL DEFAULT 'v1';`);
  }

  const now = new Date().toISOString();
  const seed = sqlite.prepare(
    `INSERT OR IGNORE INTO peak_performance_definitions (id, type, title, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const rows: [string, string, string, string][] = [
    [randomUUID(), 'individual', 'Technical Excellence', 'Demonstrating exceptional technical skills and expertise'],
    [randomUUID(), 'individual', 'Problem Solving', 'Successfully resolving complex challenges'],
    [randomUUID(), 'team', 'Collaboration', 'Achieving outstanding results through team effort'],
    [randomUUID(), 'team', 'Cross-functional Success', 'Delivering results across multiple departments'],
    [randomUUID(), 'leadership', 'Team Development', 'Successfully growing and developing team members'],
    [randomUUID(), 'leadership', 'Strategic Vision', 'Implementing successful strategic initiatives'],
    [randomUUID(), 'innovation', 'Process Improvement', 'Creating significant efficiency improvements'],
    [randomUUID(), 'innovation', 'Product Development', 'Developing successful new products or features'],
    [randomUUID(), 'crisis', 'Emergency Response', 'Successfully managing critical situations'],
    [randomUUID(), 'crisis', 'Change Management', 'Leading successful organizational change'],
  ];
  for (const [id, type, title, description] of rows) {
    seed.run(id, type, title, description, now, now);
  }
}

export function getSqlite(): Database.Database {
  if (sqliteInstance) {
    return sqliteInstance;
  }
  const dbPath = getDbPath();
  ensureDataDir(dbPath);
  ensurePrivateDbFile(dbPath);
  const sqlite = new Database(dbPath);
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('journal_mode = WAL');
  const journalMode = String(sqlite.pragma('journal_mode', { simple: true }) ?? '').toUpperCase();
  if (journalMode != 'WAL') {
    console.warn(`[sqlite] Expected WAL mode but found ${journalMode || 'unknown'}`);
  }
  const integrity = String(sqlite.pragma('quick_check', { simple: true }) ?? '');
  if (integrity !== 'ok') {
    console.warn(`[sqlite] quick_check reported: ${integrity}`);
  }
  runBootstrap(sqlite);
  sqliteInstance = sqlite;
  return sqlite;
}

export function getDb() {
  if (drizzleInstance) {
    return drizzleInstance;
  }
  const sqlite = getSqlite();
  drizzleInstance = drizzle(sqlite, { schema });
  return drizzleInstance;
}

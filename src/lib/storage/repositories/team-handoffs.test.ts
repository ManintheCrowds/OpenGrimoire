import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamHandoffInput, TeamHandoffKind } from '@/lib/team/handoff-schema';

vi.mock('server-only', () => ({}));

const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
let tempDir: string | null = null;

afterEach(() => {
  if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
  else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
  vi.resetModules();
});

async function load() {
  vi.resetModules();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-handoffs-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  const [{ getSqlite }, repo] = await Promise.all([import('@/db/client'), import('./team-handoffs')]);
  return { getSqlite, repo };
}

function input(from: string, to: string, kind: TeamHandoffKind, at: string, label: string | null = null): TeamHandoffInput {
  return { from_agent_id: from, to_agent_id: to, kind, at, label };
}

const COLS = `id, schema_version, from_agent_id, to_agent_id, kind, label, occurred_at, source, received_at`;
const VALS = `?, 1, 'agent-alpha', 'agent-beta', 'brief', 'overwritten', '2026-12-03T00:00:00.000Z', 'manual', '2026-12-03T00:00:00.000Z'`;

describe('team handoff repository', () => {
  it('appends a handoff with a server-side source and receive time', async () => {
    const { repo } = await load();
    const now = new Date('2026-12-03T06:00:00.000Z');
    const rec = repo.appendTeamHandoffRecord(
      input('agent-alpha', 'agent-beta', 'brief', '2026-12-03T05:00:00.000Z', 'topic-one brief'),
      'manual',
      now,
    );
    expect(rec).toMatchObject({
      from_agent_id: 'agent-alpha',
      to_agent_id: 'agent-beta',
      kind: 'brief',
      label: 'topic-one brief',
      at: '2026-12-03T05:00:00.000Z',
      source: 'manual',
      received_at: now.toISOString(),
      schema_version: 1,
    });
  });

  it('is append-only: the module exports only append and list functions', async () => {
    const { repo } = await load();
    const names = Object.keys(repo);
    expect(names.sort()).toEqual(['appendTeamHandoffRecord', 'listTeamHandoffEdges']);
    expect(names.some((n) => /update|delete|remove|purge|clear|edit/i.test(n))).toBe(false);
  });

  it('is append-only in storage: UPDATE, DELETE and REPLACE abort', async () => {
    const { repo, getSqlite } = await load();
    const first = repo.appendTeamHandoffRecord(input('agent-alpha', 'agent-beta', 'brief', '2026-12-03T05:00:00.000Z'), 'manual');
    const sqlite = getSqlite();
    const original = sqlite.prepare(`SELECT * FROM team_handoff_records WHERE id = ?`).get(first.id) as Record<
      string,
      unknown
    >;
    expect(() => sqlite.prepare(`UPDATE team_handoff_records SET label = 'x'`).run()).toThrow(/append-only/);
    expect(() => sqlite.prepare(`DELETE FROM team_handoff_records`).run()).toThrow(/append-only/);
    const newId = '00000000-0000-4000-8000-000000000001';
    for (const verb of ['INSERT OR REPLACE INTO', 'REPLACE INTO']) {
      expect(() => sqlite.prepare(`${verb} team_handoff_records (${COLS}) VALUES (${VALS})`).run(first.id)).toThrow(
        /append-only/,
      );
      expect(() =>
        sqlite.prepare(`${verb} team_handoff_records (seq, ${COLS}) VALUES (?, ${VALS})`).run(original.seq as number, newId),
      ).toThrow(/append-only/);
    }
    expect(() => sqlite.prepare(`INSERT INTO team_handoff_records (${COLS}) VALUES (${VALS})`).run(first.id)).toThrow(
      /append-only/,
    );
    expect(sqlite.prepare(`SELECT * FROM team_handoff_records WHERE id = ?`).get(first.id)).toEqual(original);
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM team_handoff_records`).get()).toEqual({ n: 1 });
  });

  it('aggregates edges per (from, to, kind) with count and latest handoff time', async () => {
    const { repo } = await load();
    expect(repo.listTeamHandoffEdges()).toEqual([]);
    repo.appendTeamHandoffRecord(input('agent-alpha', 'agent-beta', 'brief', '2026-12-03T05:00:00.000Z'), 'manual');
    repo.appendTeamHandoffRecord(input('agent-alpha', 'agent-beta', 'brief', '2026-12-04T05:00:00.000Z'), 'manual');
    // Out-of-order arrival: an older handoff posted later must not lower last_at.
    repo.appendTeamHandoffRecord(input('agent-alpha', 'agent-beta', 'brief', '2026-12-02T05:00:00.000Z'), 'manual');
    repo.appendTeamHandoffRecord(input('agent-alpha', 'agent-beta', 'review', '2026-12-03T07:00:00.000Z'), 'manual');
    repo.appendTeamHandoffRecord(input('agent-beta', 'agent-alpha', 'report', '2026-12-03T08:00:00.000Z'), 'manual');
    expect(repo.listTeamHandoffEdges()).toEqual([
      { source: 'agent-alpha', target: 'agent-beta', type: 'brief', count: 3, last_at: '2026-12-04T05:00:00.000Z' },
      { source: 'agent-alpha', target: 'agent-beta', type: 'review', count: 1, last_at: '2026-12-03T07:00:00.000Z' },
      { source: 'agent-beta', target: 'agent-alpha', type: 'report', count: 1, last_at: '2026-12-03T08:00:00.000Z' },
    ]);
  });
});

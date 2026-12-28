import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TeamStatusInput } from '@/lib/team/schema';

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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-team-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  const [{ getSqlite }, repo] = await Promise.all([import('@/db/client'), import('./team-status')]);
  return { getSqlite, repo };
}

function input(agent: string, task: string): TeamStatusInput {
  return {
    agent_id: agent,
    name: agent,
    topic: 'topic-one',
    task,
    state: 'working',
    blocker: null,
    waiting_on_andre: { flag: false, ask: null },
    last_activity_at: null,
  };
}

describe('team status repository', () => {
  it('appends records with a server-side source and receive time', async () => {
    const { repo } = await load();
    const now = new Date('2026-12-03T06:00:00.000Z');
    const rec = repo.appendTeamStatusRecord(input('agent-alpha', 'task one'), 'manual', now);
    expect(rec).toMatchObject({ agent_id: 'agent-alpha', source: 'manual', updated_at: now.toISOString() });
  });

  it('current row is the latest record per agent', async () => {
    const { repo } = await load();
    repo.appendTeamStatusRecord(input('agent-alpha', 'old task'), 'manual');
    repo.appendTeamStatusRecord(input('agent-beta', 'beta task'), 'manual');
    repo.appendTeamStatusRecord(input('agent-alpha', 'new task'), 'manual');
    const latest = repo.listLatestTeamStatus();
    expect(latest.map((r) => [r.agent_id, r.task])).toEqual([
      ['agent-alpha', 'new task'],
      ['agent-beta', 'beta task'],
    ]);
  });

  it('is append-only: the module exports no update or delete path', async () => {
    const { repo } = await load();
    const names = Object.keys(repo);
    expect(names.sort()).toEqual(['appendTeamStatusRecord', 'listLatestTeamStatus', 'listTeamStatusForDigest', 'listTeamStatusHistory', 'readTeamStatusBaselines', 'readTeamStatusForDigest', 'readTeamStatusHistory']);
    expect(names.some((n) => /update|delete|remove|purge|clear|edit/i.test(n))).toBe(false);
  });

  it('is append-only in storage: UPDATE and DELETE abort', async () => {
    const { repo, getSqlite } = await load();
    repo.appendTeamStatusRecord(input('agent-alpha', 'task one'), 'manual');
    const sqlite = getSqlite();
    expect(() => sqlite.prepare(`UPDATE team_status_records SET task = 'x'`).run()).toThrow(/append-only/);
    expect(() => sqlite.prepare(`DELETE FROM team_status_records`).run()).toThrow(/append-only/);
    expect(repo.listTeamStatusHistory({ limit: 10, before: null, agentId: null }).records).toHaveLength(1);
  });

  it('is append-only against REPLACE: INSERT OR REPLACE and REPLACE INTO on an existing id or seq abort', async () => {
    const { repo, getSqlite } = await load();
    const first = repo.appendTeamStatusRecord(input('agent-alpha', 'task one'), 'manual');
    repo.appendTeamStatusRecord(input('agent-beta', 'task two'), 'manual');
    const sqlite = getSqlite();
    const original = sqlite.prepare(`SELECT * FROM team_status_records WHERE id = ?`).get(first.id) as Record<
      string,
      unknown
    >;
    const cols = `id, schema_version, agent_id, name, topic, task, state, blocker, waiting_flag, waiting_ask, last_activity_at, source, received_at`;
    const vals = `?, 1, 'agent-alpha', 'agent-alpha', 'topic-one', 'overwritten', 'done', NULL, 0, NULL, NULL, 'manual', '2026-12-03T00:00:00.000Z'`;
    const newId = '00000000-0000-4000-8000-000000000001';

    for (const verb of ['INSERT OR REPLACE INTO', 'REPLACE INTO']) {
      // Same id (UNIQUE conflict).
      expect(() => sqlite.prepare(`${verb} team_status_records (${cols}) VALUES (${vals})`).run(first.id)).toThrow(
        /append-only/,
      );
      // Same seq (PRIMARY KEY conflict) under a fresh id.
      expect(() =>
        sqlite
          .prepare(`${verb} team_status_records (seq, ${cols}) VALUES (?, ${vals})`)
          .run(original.seq as number, newId),
      ).toThrow(/append-only/);
    }
    // A plain duplicate insert also aborts before the constraint.
    expect(() => sqlite.prepare(`INSERT INTO team_status_records (${cols}) VALUES (${vals})`).run(first.id)).toThrow(
      /append-only/,
    );

    const after = sqlite.prepare(`SELECT * FROM team_status_records WHERE id = ?`).get(first.id);
    expect(after).toEqual(original);
    expect(repo.listTeamStatusHistory({ limit: 10, before: null, agentId: null }).records).toHaveLength(2);
    // Ordinary appends still work after the refused writes.
    repo.appendTeamStatusRecord(input('agent-alpha', 'task three'), 'manual');
    expect(repo.listTeamStatusHistory({ limit: 10, before: null, agentId: null }).records).toHaveLength(3);
  });

  it('paginates history newest first with an opaque cursor', async () => {
    const { repo } = await load();
    for (let i = 1; i <= 5; i += 1) repo.appendTeamStatusRecord(input('agent-alpha', `task ${i}`), 'manual');
    repo.appendTeamStatusRecord(input('agent-beta', 'beta task'), 'manual');

    const first = repo.listTeamStatusHistory({ limit: 4, before: null, agentId: null });
    expect(first.records.map((r) => r.task)).toEqual(['beta task', 'task 5', 'task 4', 'task 3']);
    expect(first.next_cursor).not.toBeNull();

    const second = repo.listTeamStatusHistory({ limit: 4, before: Number(first.next_cursor), agentId: null });
    expect(second.records.map((r) => r.task)).toEqual(['task 2', 'task 1']);
    expect(second.next_cursor).toBeNull();

    const beta = repo.listTeamStatusHistory({ limit: 10, before: null, agentId: 'agent-beta' });
    expect(beta.records).toHaveLength(1);
  });
});

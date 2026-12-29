import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
let tempDir: string | null = null;

afterEach(() => {
  if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
  else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
  vi.resetModules();
});

const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe.skipIf(process.platform === 'win32')('database file permissions', () => {
  it('creates a new database file (and its WAL/SHM files) as 0600 even under a permissive umask', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-db-mode-'));
    const dbPath = path.join(tempDir, 'nested', 'opengrimoire.sqlite');
    process.env.OPENGRIMOIRE_DB_PATH = dbPath;
    const previousUmask = process.umask(0o000);
    try {
      vi.resetModules();
      const { getSqlite } = await import('@/db/client');
      const sqlite = getSqlite();
      sqlite.prepare('SELECT count(*) FROM team_status_records').get();
      expect(mode(dbPath)).toBe(0o600);
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(dbPath + suffix)) expect(mode(dbPath + suffix), suffix).toBe(0o600);
      }
      expect(mode(path.dirname(dbPath))).toBe(0o700);
      sqlite.close();
    } finally {
      process.umask(previousUmask);
    }
  });

  it('leaves an existing database file mode unchanged', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-db-mode-'));
    const dbPath = path.join(tempDir, 'opengrimoire.sqlite');
    fs.writeFileSync(dbPath, '');
    fs.chmodSync(dbPath, 0o640);
    process.env.OPENGRIMOIRE_DB_PATH = dbPath;
    vi.resetModules();
    const { getSqlite } = await import('@/db/client');
    const sqlite = getSqlite();
    expect(mode(dbPath)).toBe(0o640);
    sqlite.close();
  });
});

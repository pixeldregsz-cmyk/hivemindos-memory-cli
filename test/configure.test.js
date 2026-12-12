'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ENDPOINT = 'https://api.hivemindos.app/mcp';
const BIN = path.join(__dirname, '..', 'bin', 'hivemindos-memory.js');

function makeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hivemindos-memory-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function cli(home, args = []) {
  return spawnSync(process.execPath, [BIN, '--home', home, ...args], {
    encoding: 'utf8',
  });
}

function snapshot(root) {
  const entries = {};
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else entries[path.relative(root, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return entries;
}

function seed(home, relativePath, content) {
  const full = path.join(home, relativePath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function readJson(home, relativePath) {
  return JSON.parse(fs.readFileSync(path.join(home, relativePath), 'utf8'));
}

test('dry-run is the default and writes nothing', (t) => {
  const home = makeHome(t);
  const result = cli(home);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dry-run \(default\)/);
  assert.match(result.stdout, /Would create/);
  assert.match(
    result.stdout,
    /claude mcp add --transport http hivemindos https:\/\/api\.hivemindos\.app\/mcp/,
  );
  assert.match(result.stdout, /no files were changed/);
  assert.deepEqual(snapshot(home), {});
});

test('dry-run over existing configs changes nothing and makes no backups', (t) => {
  const home = makeHome(t);
  seed(home, path.join('.cursor', 'mcp.json'), '{"mcpServers":{"other":{"url":"https://example.invalid/mcp"}}}\n');
  seed(home, path.join('.codex', 'config.toml'), 'model = "example"\n');
  const before = snapshot(home);

  const result = cli(home, ['--dry-run']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Would update/);
  assert.deepEqual(snapshot(home), before);
});

test('--write creates all three client configs with no secrets', (t) => {
  const home = makeHome(t);
  const result = cli(home, ['--write']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(home, '.mcp.json'), {
    mcpServers: { hivemindos: { type: 'http', url: ENDPOINT } },
  });
  assert.deepEqual(readJson(home, path.join('.cursor', 'mcp.json')), {
    mcpServers: { hivemindos: { url: ENDPOINT } },
  });
  const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(codex, /\[mcp_servers\.hivemindos\]\nurl = "https:\/\/api\.hivemindos\.app\/mcp"/);

  for (const content of Object.values(snapshot(home))) {
    assert.doesNotMatch(content, /api[_-]?key|access[_-]?token|secret|authorization|headers|env/i);
  }
  // Fresh creates have nothing to back up.
  assert.equal(Object.keys(snapshot(home)).some((name) => name.includes('.bak-')), false);
});

test('--write merges into existing configs, preserving other servers, and backs up', (t) => {
  const home = makeHome(t);
  const claudeOriginal = `${JSON.stringify(
    { mcpServers: { other: { type: 'http', url: 'https://example.invalid/claude' } }, theme: 'keep-me' },
    null,
    2,
  )}\n`;
  const cursorOriginal = `${JSON.stringify(
    { mcpServers: { other: { url: 'https://example.invalid/cursor' } } },
    null,
    2,
  )}\n`;
  const codexOriginal = [
    'model = "example"',
    '',
    '[mcp_servers.other]',
    'url = "https://example.invalid/codex"',
    '',
  ].join('\n');
  seed(home, '.mcp.json', claudeOriginal);
  seed(home, path.join('.cursor', 'mcp.json'), cursorOriginal);
  seed(home, path.join('.codex', 'config.toml'), codexOriginal);

  const result = cli(home, ['--write']);

  assert.equal(result.status, 0, result.stderr);
  const claude = readJson(home, '.mcp.json');
  assert.equal(claude.theme, 'keep-me');
  assert.deepEqual(claude.mcpServers.other, { type: 'http', url: 'https://example.invalid/claude' });
  assert.deepEqual(claude.mcpServers.hivemindos, { type: 'http', url: ENDPOINT });

  const cursor = readJson(home, path.join('.cursor', 'mcp.json'));
  assert.deepEqual(cursor.mcpServers.other, { url: 'https://example.invalid/cursor' });
  assert.deepEqual(cursor.mcpServers.hivemindos, { url: ENDPOINT });

  const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(codex, /model = "example"/);
  assert.match(codex, /\[mcp_servers\.other\]\nurl = "https:\/\/example\.invalid\/codex"/);
  assert.match(codex, /\[mcp_servers\.hivemindos\]\nurl = "https:\/\/api\.hivemindos\.app\/mcp"/);

  const files = snapshot(home);
  const backups = Object.keys(files).filter((name) => name.includes('.bak-'));
  assert.equal(backups.length, 3, `expected 3 backups, saw: ${backups.join(', ')}`);
  assert.ok(backups.some((name) => files[name] === claudeOriginal));
  assert.ok(backups.some((name) => files[name] === cursorOriginal));
  assert.ok(backups.some((name) => files[name] === codexOriginal));
  assert.match(result.stdout, /Backup of previous file:/);
});

test('running --write twice is idempotent: same files, no new backups', (t) => {
  const home = makeHome(t);
  seed(home, path.join('.cursor', 'mcp.json'), '{"mcpServers":{"other":{"url":"https://example.invalid/mcp"}}}\n');

  const first = cli(home, ['--write']);
  assert.equal(first.status, 0, first.stderr);
  const afterFirst = snapshot(home);

  const second = cli(home, ['--write']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already configured/);
  assert.deepEqual(snapshot(home), afterFirst);
});

test('a wrong Codex url is corrected in place, other keys preserved', (t) => {
  const home = makeHome(t);
  const original = [
    '[mcp_servers.hivemindos]',
    'url = "https://example.invalid/old" # old endpoint',
    'startup_timeout_sec = 30',
    '',
    '[profiles.example]',
    'model = "example"',
    '',
  ].join('\n');
  seed(home, path.join('.codex', 'config.toml'), original);

  const result = cli(home, ['--write', '--only', 'codex']);

  assert.equal(result.status, 0, result.stderr);
  const codex = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(codex, /url = "https:\/\/api\.hivemindos\.app\/mcp" # old endpoint/);
  assert.match(codex, /startup_timeout_sec = 30/);
  assert.match(codex, /\[profiles\.example\]/);
  assert.equal(fs.existsSync(path.join(home, '.mcp.json')), false);
  assert.equal(fs.existsSync(path.join(home, '.cursor')), false);
  const backups = Object.keys(snapshot(home)).filter((name) => name.includes('.bak-'));
  assert.equal(backups.length, 1);
});

test('--only limits which clients are configured', (t) => {
  const home = makeHome(t);
  const result = cli(home, ['--write', '--only', 'cursor']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(Object.keys(snapshot(home)), [path.join('.cursor', 'mcp.json')]);
  assert.doesNotMatch(result.stdout, /claude mcp add/);
});

test('invalid JSON aborts before writing anything and leaves the file untouched', (t) => {
  const home = makeHome(t);
  const broken = '{ this is not json\n';
  seed(home, path.join('.cursor', 'mcp.json'), broken);

  const result = cli(home, ['--write']);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /not valid JSON/);
  assert.deepEqual(snapshot(home), { [path.join('.cursor', 'mcp.json')]: broken });
});

test('usage errors exit 2 and write nothing', (t) => {
  const home = makeHome(t);

  const badOnly = cli(home, ['--write', '--only', 'emacs']);
  assert.equal(badOnly.status, 2);
  assert.match(badOnly.stderr, /Unknown client "emacs"/);

  const badFlag = cli(home, ['--frobnicate']);
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /Unknown argument/);

  assert.deepEqual(snapshot(home), {});
});

test('--help documents the dry-run default and the Claude command', (t) => {
  const home = makeHome(t);
  const result = cli(home, ['--help']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Dry-run is the default/);
  assert.match(result.stdout, /claude mcp add --transport http hivemindos/);
  assert.deepEqual(snapshot(home), {});
});

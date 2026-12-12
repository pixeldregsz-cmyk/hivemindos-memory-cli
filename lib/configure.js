'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENDPOINT = 'https://api.hivemindos.app/mcp';
const SERVER_NAME = 'hivemindos';
const CLAUDE_COMMAND = `claude mcp add --transport http ${SERVER_NAME} ${ENDPOINT}`;

const TARGETS = [
  {
    id: 'claude',
    label: 'Claude Code',
    relativePath: '.mcp.json',
    kind: 'json',
    entry: { type: 'http', url: ENDPOINT },
  },
  {
    id: 'cursor',
    label: 'Cursor',
    relativePath: path.join('.cursor', 'mcp.json'),
    kind: 'json',
    entry: { url: ENDPOINT },
  },
  {
    id: 'codex',
    label: 'Codex',
    relativePath: path.join('.codex', 'config.toml'),
    kind: 'toml',
    entry: { url: ENDPOINT },
  },
];

const TARGET_IDS = TARGETS.map((target) => target.id);
const ONLY_ALIASES = { 'claude-code': 'claude' };

class UsageError extends Error {}
class ConfigError extends Error {}

function usage() {
  return [
    'Usage: hivemindos-memory [--write] [--only claude,cursor,codex] [--home <dir>]',
    '',
    'Configure the HivemindOS SuperAgent shared-memory MCP server for',
    'Claude Code, Cursor, and Codex in one command.',
    '',
    'Dry-run is the default: nothing is written unless --write is given.',
    'The MCP endpoint uses OAuth sign-in in the client, so no API key,',
    'token, or other secret is ever written into a config file.',
    '',
    'Options:',
    '  --write            Actually write the config files (default: dry-run)',
    '  --dry-run          Explicitly select dry-run (the default)',
    '  --only <list>      Comma-separated subset: claude,cursor,codex',
    '                     (may be repeated, e.g. --only claude --only codex)',
    '  --home <dir>       Base directory for config files',
    '                     (default: your home directory; mainly for tests)',
    '  -h, --help         Show this help',
    '  -v, --version      Show the version',
    '',
    'Examples:',
    '  hivemindos-memory                    # preview every change, write nothing',
    '  hivemindos-memory --write            # configure all three clients',
    '  hivemindos-memory --write --only cursor,codex',
    '',
    'Claude Code can also register the server itself with:',
    `  ${CLAUDE_COMMAND}`,
    '',
  ].join('\n');
}

function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function parseArgs(argv) {
  const options = {
    write: false,
    dryRun: false,
    only: null,
    home: os.homedir(),
    help: false,
    version: false,
  };
  const only = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let inlineValue = null;
    let flag = arg;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq !== -1) {
      flag = arg.slice(0, eq);
      inlineValue = arg.slice(eq + 1);
    }

    const takeValue = (name) => {
      if (inlineValue !== null) {
        if (inlineValue === '') throw new UsageError(`${name} requires a value.`);
        return inlineValue;
      }
      i += 1;
      if (i >= argv.length || argv[i].startsWith('--')) {
        throw new UsageError(`${name} requires a value.`);
      }
      return argv[i];
    };

    switch (flag) {
      case '--write':
        if (inlineValue !== null) throw new UsageError('--write does not take a value.');
        options.write = true;
        break;
      case '--dry-run':
        if (inlineValue !== null) throw new UsageError('--dry-run does not take a value.');
        options.dryRun = true;
        break;
      case '--only': {
        const value = takeValue('--only');
        for (const part of value.split(',')) {
          const name = part.trim().toLowerCase();
          if (!name) continue;
          const id = ONLY_ALIASES[name] || name;
          if (!TARGET_IDS.includes(id)) {
            throw new UsageError(
              `Unknown client "${part.trim()}" for --only. Valid values: ${TARGET_IDS.join(', ')}.`,
            );
          }
          if (!only.includes(id)) only.push(id);
        }
        break;
      }
      case '--home':
        options.home = path.resolve(expandHome(takeValue('--home')));
        break;
      case '-h':
      case '--help':
        options.help = true;
        break;
      case '-v':
      case '--version':
        options.version = true;
        break;
      default:
        throw new UsageError(`Unknown argument: ${arg}`);
    }
  }

  if (options.write && options.dryRun) {
    throw new UsageError('Pass either --write or --dry-run, not both.');
  }
  if (only.length > 0) {
    // Keep a stable, canonical order regardless of the order typed.
    options.only = TARGET_IDS.filter((id) => only.includes(id));
  } else if (argv.some((arg) => arg === '--only' || arg.startsWith('--only='))) {
    throw new UsageError(`--only requires at least one of: ${TARGET_IDS.join(', ')}.`);
  }
  return options;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isConfiguredJsonEntry(target, entry) {
  if (!isPlainObject(entry)) return false;
  if (entry.url !== ENDPOINT) return false;
  // Claude Code's .mcp.json entries name the transport; normalize a
  // missing/wrong type once, then stay idempotent. Extra keys a user
  // added themselves are left exactly as they are.
  if (target.id === 'claude' && entry.type !== 'http') return false;
  return true;
}

function planJson(target, filePath, exists, originalContent) {
  if (!exists) {
    const document = { mcpServers: { [SERVER_NAME]: { ...target.entry } } };
    return {
      action: 'create',
      newContent: `${JSON.stringify(document, null, 2)}\n`,
      detail: `add mcpServers.${SERVER_NAME} = ${JSON.stringify(target.entry)}`,
    };
  }

  let document;
  try {
    document = JSON.parse(originalContent);
  } catch (error) {
    throw new ConfigError(
      `${filePath} is not valid JSON (${error.message}). ` +
        'Fix or move that file first; it was left untouched and nothing was written.',
    );
  }
  if (!isPlainObject(document)) {
    throw new ConfigError(
      `${filePath} must contain a JSON object at the top level. ` +
        'It was left untouched and nothing was written.',
    );
  }
  if (document.mcpServers !== undefined && !isPlainObject(document.mcpServers)) {
    throw new ConfigError(
      `${filePath} has an "mcpServers" value that is not an object. ` +
        'It was left untouched and nothing was written.',
    );
  }

  const existing = isPlainObject(document.mcpServers)
    ? document.mcpServers[SERVER_NAME]
    : undefined;
  if (isConfiguredJsonEntry(target, existing)) {
    return {
      action: 'none',
      newContent: originalContent,
      detail: `mcpServers.${SERVER_NAME} already points at ${ENDPOINT}`,
    };
  }

  // Merge: preserve every other top-level key and every other server.
  // Only the hivemindos entry is set, to the canonical secret-free entry.
  const merged = { ...document };
  merged.mcpServers = {
    ...(isPlainObject(document.mcpServers) ? document.mcpServers : {}),
    [SERVER_NAME]: { ...target.entry },
  };
  return {
    action: 'update',
    newContent: `${JSON.stringify(merged, null, 2)}\n`,
    detail:
      existing === undefined
        ? `add mcpServers.${SERVER_NAME} = ${JSON.stringify(target.entry)} (other servers preserved)`
        : `replace mcpServers.${SERVER_NAME} with ${JSON.stringify(target.entry)} (other servers preserved)`,
  };
}

const TOML_SECTION = `[mcp_servers.${SERVER_NAME}]`;
const TOML_COMMENT = '# HivemindOS shared memory (OAuth sign-in in the client; no keys stored here)';

function tomlSectionText(eol) {
  return `${TOML_COMMENT}${eol}${TOML_SECTION}${eol}url = "${ENDPOINT}"${eol}`;
}

function planToml(target, filePath, exists, originalContent) {
  if (!exists) {
    return {
      action: 'create',
      newContent: tomlSectionText('\n'),
      detail: `add ${TOML_SECTION} with url = "${ENDPOINT}"`,
    };
  }

  const eol = originalContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = originalContent.split(/\r\n|\n|\r/);

  // Refuse forms this small merger cannot edit safely instead of
  // producing a duplicate/conflicting definition. The file is untouched.
  for (const line of lines) {
    if (/^\s*mcp_servers\s*=/.test(line) || /^\s*mcp_servers\s*\.\s*hivemindos\s*(\.|=)/.test(line)) {
      throw new ConfigError(
        `${filePath} defines the MCP servers with an inline table or dotted key, ` +
          `which this tool will not rewrite. Add url = "${ENDPOINT}" under ` +
          `${TOML_SECTION} by hand instead; the file was left untouched and nothing was written.`,
      );
    }
  }

  const headerIndexes = [];
  lines.forEach((line, index) => {
    const match = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (match && match[1].replace(/["'\s]/g, '') === `mcp_servers.${SERVER_NAME}`) {
      headerIndexes.push(index);
    }
  });
  if (headerIndexes.length > 1) {
    throw new ConfigError(
      `${filePath} contains ${TOML_SECTION} more than once. ` +
        'Fix that first; the file was left untouched and nothing was written.',
    );
  }

  if (headerIndexes.length === 0) {
    let prefix = originalContent;
    if (prefix.length > 0 && !prefix.endsWith('\n')) prefix += eol;
    if (prefix.length > 0 && !prefix.endsWith(`${eol}${eol}`)) prefix += eol;
    return {
      action: 'update',
      newContent: prefix + tomlSectionText(eol),
      detail: `append ${TOML_SECTION} with url = "${ENDPOINT}" (existing settings preserved)`,
    };
  }

  const start = headerIndexes[0];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) {
      end = i;
      break;
    }
  }

  const urlIndexes = [];
  for (let i = start + 1; i < end; i += 1) {
    if (/^\s*url\s*=/.test(lines[i])) urlIndexes.push(i);
  }
  if (urlIndexes.length > 1) {
    throw new ConfigError(
      `${filePath} sets "url" more than once inside ${TOML_SECTION}. ` +
        'Fix that first; the file was left untouched and nothing was written.',
    );
  }

  if (urlIndexes.length === 1) {
    const line = lines[urlIndexes[0]];
    const match = line.match(/^(\s*)url\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(#.*)?$/);
    const currentUrl = match ? (match[2] !== undefined ? match[2] : match[3]) : null;
    if (currentUrl === ENDPOINT) {
      return {
        action: 'none',
        newContent: originalContent,
        detail: `${TOML_SECTION} already points at ${ENDPOINT}`,
      };
    }
    const indent = line.match(/^\s*/)[0];
    const comment = match && match[4] ? ` ${match[4]}` : '';
    const updated = [...lines];
    updated[urlIndexes[0]] = `${indent}url = "${ENDPOINT}"${comment}`;
    return {
      action: 'update',
      newContent: updated.join(eol),
      detail: `set url = "${ENDPOINT}" inside ${TOML_SECTION} (other settings preserved)`,
    };
  }

  const updated = [...lines];
  updated.splice(start + 1, 0, `url = "${ENDPOINT}"`);
  return {
    action: 'update',
    newContent: updated.join(eol),
    detail: `add url = "${ENDPOINT}" inside ${TOML_SECTION} (other settings preserved)`,
  };
}

function planTarget(home, target) {
  const filePath = path.join(home, target.relativePath);
  let originalContent = null;
  try {
    originalContent = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new ConfigError(`Cannot read ${filePath}: ${error.message}`);
    }
  }
  const exists = originalContent !== null;
  const planned =
    target.kind === 'json'
      ? planJson(target, filePath, exists, originalContent)
      : planToml(target, filePath, exists, originalContent);
  return { target, filePath, exists, originalContent, ...planned };
}

function backupPathFor(filePath) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
    .replace('T', '-');
  let candidate = `${filePath}.bak-${stamp}`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.bak-${stamp}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function writePlan(plan) {
  const directory = path.dirname(plan.filePath);
  fs.mkdirSync(directory, { recursive: true });

  let backupPath = null;
  if (plan.exists) {
    backupPath = backupPathFor(plan.filePath);
    fs.copyFileSync(plan.filePath, backupPath, fs.constants.COPYFILE_EXCL);
  }

  // Write to a temp file in the same directory, then rename over the
  // target so a crash mid-write cannot leave a half-written config.
  const tempPath = `${plan.filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    fs.writeFileSync(tempPath, plan.newContent, { encoding: 'utf8', flag: 'wx' });
    if (plan.exists) {
      fs.chmodSync(tempPath, fs.statSync(plan.filePath).mode);
    }
    fs.renameSync(tempPath, plan.filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Temp file may never have been created; the original error stands.
    }
    throw error;
  }
  return backupPath;
}

function run(argv, io = {}) {
  const out = io.stdout || ((text) => process.stdout.write(text));
  const err = io.stderr || ((text) => process.stderr.write(text));

  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      err(`Error: ${error.message}\n\n${usage()}`);
      return 2;
    }
    throw error;
  }

  if (options.help) {
    out(usage());
    return 0;
  }
  if (options.version) {
    out(`${require('../package.json').version}\n`);
    return 0;
  }

  const selected = options.only
    ? TARGETS.filter((target) => options.only.includes(target.id))
    : TARGETS;

  // Preflight every selected target before writing anything, so one
  // unreadable/invalid config cannot leave a half-configured set.
  let plans;
  try {
    plans = selected.map((target) => planTarget(options.home, target));
  } catch (error) {
    if (error instanceof ConfigError) {
      err(`Error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }

  const lines = [];
  lines.push('HivemindOS shared-memory MCP setup');
  lines.push(`Endpoint: ${ENDPOINT} (OAuth sign-in in the client; no keys or secrets are written)`);
  lines.push(options.write ? 'Mode: write' : 'Mode: dry-run (default) — nothing will be written');
  lines.push('');

  for (const plan of plans) {
    const verb =
      plan.action === 'none'
        ? 'Already configured'
        : options.write
          ? plan.action === 'create'
            ? 'Create'
            : 'Update'
          : plan.action === 'create'
            ? 'Would create'
            : 'Would update';
    lines.push(`${plan.target.label}: ${verb} ${plan.filePath}`);
    lines.push(`  ${plan.detail}`);
  }

  if (selected.some((target) => target.id === 'claude')) {
    lines.push('');
    lines.push('Claude Code registration (recommended): run this once and Claude Code');
    lines.push('registers the server itself; sign in with OAuth when it first connects:');
    lines.push(`  ${CLAUDE_COMMAND}`);
    lines.push('The .mcp.json entry above is the file-based equivalent (project-style');
    lines.push('config); copy it into a project root if you prefer per-project scope.');
  }

  if (!options.write) {
    lines.push('');
    lines.push('Dry-run only: no files were changed. Re-run with --write to apply.');
    out(`${lines.join('\n')}\n`);
    return 0;
  }

  const results = [];
  try {
    for (const plan of plans) {
      if (plan.action === 'none') {
        results.push(`${plan.target.label}: already configured, left as-is (${plan.filePath})`);
      } else {
        const backupPath = writePlan(plan);
        results.push(
          `${plan.target.label}: ${plan.action === 'create' ? 'created' : 'updated'} ${plan.filePath}`,
        );
        if (backupPath) results.push(`  Backup of previous file: ${backupPath}`);
      }
    }
  } catch (error) {
    err(`Error: failed while writing: ${error.message}\n`);
    if (results.length > 0) err(`Completed before the failure:\n${results.join('\n')}\n`);
    return 1;
  }

  lines.push('');
  lines.push(...results);
  lines.push('');
  lines.push('Done. Restart (or reload) each client and complete the OAuth sign-in');
  lines.push('prompt on first connection so it can use the shared memory.');
  out(`${lines.join('\n')}\n`);
  return 0;
}

module.exports = {
  CLAUDE_COMMAND,
  ENDPOINT,
  SERVER_NAME,
  TARGETS,
  ConfigError,
  UsageError,
  parseArgs,
  planTarget,
  run,
  usage,
};

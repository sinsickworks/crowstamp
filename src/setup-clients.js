// Adds `crowstamp mcp` to Codex or Claude Code, only through that client's own
// "mcp add" command and only when a person asked for it. Setup never opens a
// client's configuration file.
//
// "codex mcp add" replaces an entry of the same name without asking, so the
// name is looked up first, and nothing is added unless the client itself says
// that the name is free. An answer that cannot be read counts as taken.

import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, realpathSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BIN, SetupError } from './setup-node.js';

export const SERVER_NAME = 'crowstamp';
const ABSENT = /No MCP server (?:named|found)/i;
const WINDOWS = process.platform === 'win32';

function readCodex(stdout) {
  const { transport, enabled } = JSON.parse(stdout);
  if (transport?.type !== 'stdio') return { command: '', args: '' };
  return { command: String(transport.command), args: (transport.args ?? []).join(' '), disabled: enabled === false };
}

// Claude Code prints the arguments joined by spaces, so both clients are compared that way.
function readClaude(stdout) {
  const field = name => new RegExp(`^\\s*${name}:[ \\t]*(.*?)\\s*$`, 'm').exec(stdout)?.[1];
  if (field('Type') === undefined) throw new Error('unknown format');
  return { command: field('Command') ?? '', args: field('Args') ?? '' };
}

export const CLIENTS = Object.freeze({
  codex: {
    title: 'Codex',
    get: ['mcp', 'get', SERVER_NAME, '--json'],
    add: ['mcp', 'add', SERVER_NAME, '--'],
    remove: `codex mcp remove ${SERVER_NAME}`,
    read: readCodex
  },
  claude: {
    title: 'Claude Code',
    get: ['mcp', 'get', SERVER_NAME],
    add: ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--'],
    remove: `claude mcp remove ${SERVER_NAME}`,
    read: readClaude
  }
});

/** The absolute path of a command on PATH, or null. Never looks in the current folder. */
export function findCommand(name, env = process.env) {
  const key = Object.keys(env).find(item => (WINDOWS ? item.toUpperCase() : item) === 'PATH');
  for (const entry of (env[key] ?? '').split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir)) continue;
    for (const extension of WINDOWS ? ['.exe', '.cmd', '.bat'] : ['']) {
      const file = path.join(dir, name + extension);
      try {
        if (!statSync(file).isFile()) continue;
        accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Not here: try the next one.
      }
    }
  }
  return null;
}

const real = file => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};

/**
 * How a client should start the MCP server. A node found on PATH is preferred
 * to process.execPath when both are the same program: with Homebrew or nvm the
 * second is a versioned path that an upgrade removes.
 */
export function serverCommand(home, env = process.env) {
  const onPath = findCommand('node', env);
  const node = onPath && real(onPath) === real(process.execPath) ? onPath : process.execPath;
  return [node, BIN, 'mcp', '--home', home];
}

const fold = text => (WINDOWS ? text.replaceAll('/', '\\').toLowerCase() : text);

/** Whether an existing entry already starts this copy of Crowstamp for this home. */
export function sameServer({ command, args }, home) {
  const program = path.basename(command).toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  const tails = [`mcp --home ${home}`];
  // Without --home the server uses the default home, as the README describes.
  if (fold(home) === fold(path.join(os.homedir(), '.raven'))) tails.push('mcp');
  if (program === 'crowstamp') return tails.some(tail => fold(args) === fold(tail));
  if (program !== 'node') return false;
  return tails.some(tail => fold(args).endsWith(fold(` ${tail}`)) && real(args.slice(0, -tail.length - 1)) === real(BIN));
}

/**
 * Arguments for cmd.exe, which Windows needs to run the .cmd files npm
 * installs. Inside quotes only a quote and % keep a meaning, and % cannot be
 * escaped there, so a path with either is refused rather than changed.
 */
export function batchArguments(file, args) {
  const quoted = [file, ...args].map(value => {
    if (/["%\r\n]/.test(value)) throw new SetupError('unsafe-path', 'A path contains a character that cannot be passed on safely (a quote or %).');
    return `"${value.replace(/\\+$/, '$&$&')}"`;
  });
  return ['/d', '/v:off', '/s', '/c', `"${quoted.join(' ')}"`];
}

function stopClient(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (!WINDOWS) {
    child.kill('SIGKILL');
    return;
  }
  // A Windows command shim and its client can both hold the working folder.
  return new Promise(resolve => {
    const stop = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore', windowsHide: true, timeout: 5000
    });
    stop.once('error', () => child.kill());
    stop.once('close', code => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) child.kill();
      resolve();
    });
  });
}

function run(file, args, { env, cwd, timeoutMs }) {
  const batch = WINDOWS && /\.(?:cmd|bat)$/i.test(file);
  const options = { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: batch };
  const child = batch
    ? spawn(process.env.ComSpec ?? 'cmd.exe', batchArguments(file, args), options)
    : spawn(file, args, options);
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    let timedOut = false;
    let stopping;
    const finish = async code => {
      clearTimeout(timer);
      await stopping;
      resolve({ code: timedOut ? 'timeout' : code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stopping = stopClient(child);
      // Wait for close before letting setup remove the temporary directory.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.once('error', error => finish(error.code ?? 'error'));
    child.once('close', finish);
  });
}

/**
 * Adds the server to one client. Resolves to { client, state } and, for
 * anything that needs a person, a message. States: added, unchanged (already
 * there), conflict (the name is used for something else), not-found (no such
 * client on PATH), failed.
 */
export async function registerClient(client, { home, env = process.env, timeoutMs = 60_000 }) {
  const { title, get, add, remove, read } = CLIENTS[client];
  const result = (state, message) => ({ client, state, ...(message ? { message } : {}) });
  const file = findCommand(client, env);
  if (!file) return result('not-found', `The "${client}" command is not on PATH. Install ${title}, then run setup again with --${client}.`);
  if (BIN.split(path.sep).includes('_npx')) {
    return result('failed', 'This copy of Crowstamp runs from the npx cache, which npm may empty. Install it with "npm install -g @sinsickworks/crowstamp", then run setup again.');
  }
  // An empty folder of our own: no project's settings apply there, and Claude
  // Code does not start servers to check them in a folder nobody has trusted.
  // Starting ours would add an agent session to the node.
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'crowstamp-setup-'));
  const lookUp = async () => {
    const answer = await run(file, get, { env, cwd, timeoutMs });
    if (answer.code === 0) {
      try {
        return read(answer.stdout);
      } catch {
        return 'unknown';
      }
    }
    return typeof answer.code === 'number' && ABSENT.test(answer.stdout + answer.stderr) ? 'absent' : 'unknown';
  };
  try {
    const before = await lookUp();
    if (before === 'unknown') return result('failed', `Could not read ${title}'s MCP servers with "${client} mcp get ${SERVER_NAME}", so nothing was added.`);
    if (before !== 'absent') {
      if (!sameServer(before, home)) {
        return result('conflict', `${title} already has a different MCP server called "${SERVER_NAME}". It was not changed. To replace it, run "${remove}", then run setup again.`);
      }
      return before.disabled ? result('unchanged', `The server is already in ${title}, but it is turned off there.`) : result('unchanged');
    }
    const added = await run(file, [...add, ...serverCommand(home, env)], { env, cwd, timeoutMs });
    // What the client says it has now decides, not the exit code.
    const after = await lookUp();
    if (typeof after === 'object' && sameServer(after, home)) return result('added');
    return result('failed', `"${client} mcp add" ended with ${typeof added.code === 'number' ? `exit code ${added.code}` : added.code}, and the server could not be confirmed in ${title}. Check "${client} mcp get ${SERVER_NAME}".`);
  } catch (error) {
    if (error instanceof SetupError) return result('failed', error.message);
    return result('failed', `Could not run the "${client}" command (${error.code ?? 'error'}).`);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

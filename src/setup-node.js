// The part of setup that touches a node's home: create it once, never change
// an existing one, and start the node in the background if nothing answers.

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LABEL } from './protocol.js';
import { Store } from './store.js';

export const BIN = fileURLToPath(new URL('../bin/crowstamp.js', import.meta.url));

/** A step that could not be done. The code is for scripts, the message for people. */
export class SetupError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// What Store.init writes besides the identity, and the logs a node adds later.
// Creating a node over any of these would reset counters or replace peers.
const NODE_FILES = ['config.json', 'peers.json', 'state.json', 'control.token', 'changes.jsonl', 'evidence.jsonl'];

/** Reads a home without changing it: { store, node } where node is null if none was created there yet. */
export function readHome(home) {
  const store = new Store(home);
  const folder = statSync(store.home, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) throw new SetupError('home-not-a-folder', `${store.home} is a file. Choose a folder with --home <dir>.`);
  if (!store.exists()) {
    const found = NODE_FILES.filter(name => existsSync(store.file(name)));
    if (found.length) {
      throw new SetupError('home-in-use', `${store.home} has no identity.json but already holds ${found.join(', ')}. `
        + 'Setup would overwrite them, so nothing was changed. Restore identity.json from a backup, or choose another folder with --home <dir>.');
    }
    return { store, node: null };
  }
  try {
    const { identity, config } = store.load();
    if (!LABEL.test(identity.label) || !store.token()) throw new Error('incomplete');
    return { store, node: { label: identity.label, config } };
  } catch {
    throw new SetupError('home-damaged', `The Crowstamp node in ${store.home} cannot be read: a file is missing, damaged or not readable. `
      + 'Nothing was changed. Check the folder and its permissions, or choose another folder with --home <dir>.');
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Makes sure a node answers for this home. Returns 'running' when one already
 * did, 'started' when this call started it, or 'stopped' when start is false.
 * Anything else on the control connection is an error: a second node must not
 * be started next to it.
 */
export async function ensureNode({ home, admin, start = true, env = process.env, timeoutMs = 30_000, spawnNode = spawn }) {
  const answers = async quiet => {
    try {
      await admin(home, 'status');
      return true;
    } catch (error) {
      if (quiet.includes(error.code)) return false;
      throw error;
    }
  };
  if (await answers(['not-running', 'closed'])) return 'running';
  if (!start) return 'stopped';

  // Detached and without any of our streams, so that it outlives this terminal
  // and a program reading our output is not kept waiting for the node to end.
  // It runs in its own home, not in the folder the person happened to be in.
  const child = spawnNode(process.execPath, [BIN, 'up', '--home', home], { cwd: home, env, detached: true, stdio: 'ignore', windowsHide: true });
  let ended = null;
  child.once('error', error => { ended = error.code ?? 'error'; });
  child.once('exit', code => { ended = `exit code ${code}`; });
  child.unref();
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const over = ended;
    // Asked once more after it ended: another process may have started the node meanwhile.
    if (await answers(['not-running', 'closed'])) return over === null ? 'started' : 'running';
    if (over !== null) throw new SetupError('start-failed', `The node did not start (${over}). Run "crowstamp up" with the same home to see why.`);
    await sleep(150);
  }
  child.kill();
  throw new SetupError('start-timeout', `The node did not answer within ${timeoutMs / 1000} seconds, so it was stopped again. Run "crowstamp up" with the same home to see why.`);
}

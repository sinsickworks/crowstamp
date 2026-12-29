// Guided setup: create the node if there is none, start it in the background,
// pair it with one other node, and add the MCP server to agent clients. Every
// step can be run again: what is already there is kept, never replaced.
//
// In a terminal it asks. With --json, --no-input or without a terminal it
// asks nothing and does only what the options say. Pairing codes are printed
// to the person who asked for them and are never written to disk.

import { defaultHome } from './store.js';
import { EXIT } from './judge.js';
import { LABEL } from './protocol.js';
import { relayUrl } from './relay.js';
import { CLIENTS, findCommand, registerClient, SERVER_NAME, serverCommand } from './setup-clients.js';
import { ensureNode, readHome, SetupError } from './setup-node.js';
import { Cancelled, createPrompter } from './setup-prompt.js';

export const PAIR_MODES = Object.freeze(['none', 'invite', 'accept', 'link', 'join']);

/** Options that only setup has. The CLI adds its common ones, such as --home and --label. */
export const SETUP_OPTIONS = Object.freeze({
  pair: { type: 'string' },
  codex: { type: 'boolean' },
  claude: { type: 'boolean' },
  'no-start': { type: 'boolean' },
  'no-input': { type: 'boolean' }
});

const USAGE = `Usage: crowstamp setup [--label <name>] [--pair ${PAIR_MODES.join('|')}] [--codex] [--claude] [--no-start] [--no-input] [--json]
                       [--relay <https-url>] [--stun <url> | --no-stun] [--turn bu-ble] [--wait <seconds>] [--home <dir>]`;
const SETTINGS = ['relay', 'no-relay', 'stun', 'no-stun', 'turn', 'no-turn'];
const COMMON = ['home', 'label', 'json', 'wait', ...SETTINGS];
const MAX_CODE_INPUT = 64 * 1024;

// The node itself is gone or not to be trusted: asking for another code would not help.
const NODE_GONE = new Set(['no-node', 'not-running', 'not-answering', 'unverified-node', 'unauthorized', 'closed']);

const codeOf = error => (typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(error.code) ? error.code : 'failed');

/** Everything that can be refused is refused here, before anything is created or changed. */
function readOptions({ values, args, interactive, UsageError, stunList, turnService, oneOf }) {
  const allowed = [...COMMON, ...Object.keys(SETUP_OPTIONS)];
  const unknown = Object.keys(values).find(name => !allowed.includes(name));
  if (unknown) throw new UsageError(`setup does not take --${unknown}.\n${USAGE}`);
  const pair = values.pair ?? null;
  if (pair !== null && !PAIR_MODES.includes(pair)) throw new UsageError(`--pair is one of ${PAIR_MODES.join(', ')}.`);
  if (args.length > (pair === 'accept' ? 1 : 0)) throw new UsageError(`Only "--pair accept" takes one code.\n${USAGE}`);
  if (['link', 'join'].includes(pair) && !interactive) {
    throw new UsageError(`--pair ${pair} needs a person at a terminal, without --json or --no-input. Scripts can use --pair invite and --pair accept.`);
  }
  if (values['no-start'] && ![null, 'none'].includes(pair)) throw new UsageError('Pairing needs a running node: leave out --no-start or --pair.');
  const wait = values.wait === undefined ? 20 : Number(values.wait);
  if (values.wait === '' || !Number.isFinite(wait) || wait < 0) throw new UsageError('--wait is a number of seconds.');
  if (values.label !== undefined && !LABEL.test(values.label)) throw new UsageError('--label takes lowercase letters, digits and dashes, and starts with a letter.');
  for (const name of ['relay', 'stun', 'turn']) oneOf(values, name);
  const wanted = {};
  if (values.relay) {
    try {
      wanted.relay = relayUrl(values.relay);
    } catch (error) {
      throw new UsageError(error.message);
    }
  }
  if (values['no-relay']) wanted.relay = null;
  if (values.stun) wanted.stun = stunList(values.stun);
  if (values['no-stun']) wanted.stun = [];
  if (values.turn) wanted.turn = turnService(values.turn);
  if (values['no-turn']) wanted.turn = null;
  return { pair, wait, wanted };
}

/** An existing node keeps its name and settings: a difference is an error, not an update. */
function checkExisting(node, { label, wanted, UsageError, command }) {
  if (label !== undefined && label !== node.label) {
    throw new UsageError(`This home already has a node called "${node.label}". Leave out --label to use it, or choose another folder with --home <dir>.`);
  }
  const current = { relay: node.config.relay ?? null, stun: node.config.stun ?? [], turn: node.config.turn ?? null };
  const changed = Object.keys(wanted).filter(name => JSON.stringify(wanted[name]) !== JSON.stringify(current[name]));
  if (changed.length) {
    throw new UsageError(`This home already has a node with other settings (${changed.join(', ')}). Setup does not change them: use ${command('config')}, then restart the node.`);
  }
}

async function readCode(input, UsageError) {
  if (input.isTTY) throw new UsageError('Give the code as an argument or on standard input.');
  let text = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    text += chunk;
    if (text.length > MAX_CODE_INPUT) throw new UsageError('Standard input is too long to be a code.');
  }
  if (!text.trim()) throw new UsageError('Give the code as an argument or on standard input.');
  return text.trim();
}

async function yes(prompter, question) {
  for (;;) {
    const answer = (await prompter.ask(`${question} [y/N] `)).toLowerCase();
    if (['y', 'yes'].includes(answer)) return true;
    if (['', 'n', 'no'].includes(answer)) return false;
  }
}

/**
 * Runs setup and returns the exit code: 0 done, 2 waiting for the other person
 * or stopped before the end, 3 a step failed. Wrong options throw UsageError
 * before anything is changed. The second argument is for tests.
 */
export async function runSetup(
  { home: givenHome, values, args, admin, waitForLink, stunList, turnService, oneOf, UsageError, linkPair, probe },
  { env = process.env, input = process.stdin, output = process.stdout, interactive: terminal = Boolean(input.isTTY && output.isTTY), startTimeoutMs, spawnNode } = {}
) {
  const interactive = terminal && !values.json && !values['no-input'];
  const { pair, wait, wanted } = readOptions({ values, args, interactive, UsageError, stunList, turnService, oneOf });
  const report = { schema: 'crowstamp.setup/1', status: 'pass', node: null, pairing: { mode: pair ?? 'none', state: 'none' }, clients: [], probe: null, errors: [], next: [] };
  let home = givenHome;
  let prompter = null;

  const say = (text = '') => {
    if (!values.json) output.write(`${text}\n`);
  };
  // Commands shown to the person work as they are, also for a home that is not the default.
  // Those hold quotes of their own, so they are set off with backticks instead.
  const command = text => (home === defaultHome() ? `"crowstamp ${text}"` : `\`crowstamp ${text} --home "${home}"\``);
  const next = text => report.next.push(text);
  const failed = (step, error) => {
    report.errors.push({ step, code: codeOf(error), message: error.message });
    say(`Problem: ${error.message}`);
  };

  // ------------------------------------------------------------------ node

  async function prepareNode() {
    let { store, node } = readHome(home);
    home = store.home;
    const created = !node;
    if (node) {
      checkExisting(node, { label: values.label, wanted, UsageError, command });
      say(`Using the Crowstamp node "${node.label}" in ${home}. Its keys, peers and settings stay as they are.`);
    } else {
      let label = values.label;
      if (!label && !interactive) throw new UsageError('There is no node in this home yet. Give it a name: --label <name> (lowercase letters, digits, dashes).');
      if (!label) say(`There is no Crowstamp node in ${home} yet. The people you pair with will see the name you give it.`);
      while (!label) {
        const answer = await prompter.ask('Name for this node (lowercase letters, digits, dashes): ');
        if (LABEL.test(answer)) label = answer;
        else say('Start with a letter and use up to 32 lowercase letters, digits and dashes, for example "seoul".');
      }
      const settings = { relay: null, stun: stunList(['default']), turn: null, ...wanted };
      store.init({ label, ...settings });
      node = { label };
      say(`Created the node "${label}" in ${home}.`);
      if (settings.stun.length) say(`STUN is on (${settings.stun.join(', ')}): the server sees this machine's public address, never a change. ${command('config --no-stun')} turns it off.`);
      if (settings.turn) say(`TURN is on (${settings.turn}). When two nodes cannot connect directly, their encrypted packets go through the TURN server, which cannot read them.`);
    }
    report.node = { label: node.label, home, created, state: 'stopped' };
  }

  async function startNode() {
    const state = await ensureNode({ home, admin, start: !values['no-start'], env, timeoutMs: startTimeoutMs, spawnNode });
    report.node.state = state;
    if (state === 'running') say('The node is running.');
    if (state === 'started') say(`Started the node in the background. It runs until ${command('stop')} or until this machine restarts. Some terminal apps also end it when you close them. Run setup again to start it.`);
    if (state === 'stopped') {
      say('The node is not running (--no-start).');
      next(`Start the node with ${command('up')}.`);
    }
  }

  // --------------------------------------------------------------- pairing

  const generations = async () => new Map((await admin(home, 'peers')).map(peer => [peer.name, peer.link.gen ?? 0]));

  function showCode(result) {
    if (result.turn === 'unavailable') say('Note: the TURN service did not answer, so this code only offers a direct connection.');
    say();
    say(result.code);
    say();
  }

  async function invite() {
    const result = await admin(home, 'invite');
    Object.assign(report.pairing, { state: 'waiting', code: result.code, expiresInMinutes: result.expiresInMinutes, ...(result.turn ? { turn: result.turn } : {}) });
    say(`Invite code, valid for ${result.expiresInMinutes} minutes while the node keeps running. Send it to the other person over a channel you trust.`);
    say('It holds this machine\'s network addresses, so do not post it publicly.');
    showCode(result);
    say(`They run "crowstamp accept" (or "crowstamp setup --pair accept") with it and send you a reply code.`);
  }

  /** Hands a code to the node and records what came of it. */
  async function accept(code) {
    const before = await generations();
    const result = await admin(home, 'accept', { code });
    const after = before.get(result.peer) ?? 0;
    delete report.pairing.expiresInMinutes;
    delete report.pairing.code;
    delete report.pairing.turn;
    Object.assign(report.pairing, { state: 'waiting', peer: result.peer }, result.safety ? { safety: result.safety, verified: false } : {});
    if (result.code) {
      Object.assign(report.pairing, { code: result.code, ...(result.turn ? { turn: result.turn } : {}) });
      say(`${result.kind === 'reply' ? 'Reply' : 'Answer'} code for ${result.peer}. Send it back to them; it holds this machine's network addresses.`);
      showCode(result);
    }
    return { ...result, after };
  }

  async function connected(peer, after) {
    const link = wait > 0 ? await waitForLink(home, peer, wait, after) : null;
    if (link) {
      Object.assign(report.pairing, { state: 'connected', link });
      say(`Connected to ${peer}.`);
    } else {
      report.pairing.state = 'opening';
      say(`Not connected to ${peer} yet.`);
    }
    return link;
  }

  /** Asks for a code until the node takes one. Returns null when the person leaves it for later. */
  async function askForCode(prompt) {
    for (;;) {
      const code = await prompter.ask(prompt);
      if (!code) return null;
      try {
        return await accept(code);
      } catch (error) {
        if (error instanceof Cancelled || NODE_GONE.has(error.code)) throw error;
        say(error.message);
      }
    }
  }

  async function pairByCode(mode) {
    let result;
    if (mode === 'invite') {
      await invite();
      if (!interactive) return;
      result = await askForCode('Paste their reply code (Enter to do this later): ');
    } else {
      result = args[0] || !interactive ? await accept(args[0] ?? codeFromInput) : await askForCode('Paste the code they sent you (Enter to do this later): ');
    }
    if (!result) return;
    if (!result.code) {
      await connected(result.peer, result.after);
      return;
    }
    if (!interactive) return;
    // The other person has to accept our code first, which can take minutes.
    for (;;) {
      const answer = await prompter.ask(`Press Enter once ${result.peer} has accepted it, or type "later": `);
      if (answer.toLowerCase() === 'later' || await connected(result.peer, result.after)) return;
    }
  }

  async function pairByLink(role) {
    // Only an explicit verified: true means that the person has compared the numbers already.
    const { peer, safety, link, verified } = await linkPair({ home, role, ask: prompter.ask, write: prompter.write, cancelled: prompter.cancelled });
    Object.assign(report.pairing, { state: link ? 'connected' : 'opening', peer, safety, verified: verified === true, ...(link ? { link } : {}) });
    say(link ? `Paired with ${peer} and connected.` : `Paired with ${peer}, but not connected yet.`);
  }

  /** The step no program can do: only two people comparing numbers can tell that nobody changed the codes. */
  async function verify() {
    const { peer, safety, verified } = report.pairing;
    if (!safety || verified) return;
    say();
    say(`Safety number for ${peer}: ${safety}`);
    say(`Compare it with ${peer} over the phone or in person, not in the chat that carried the codes.`);
    if (!interactive) return;
    for (;;) {
      const answer = (await prompter.ask('Is theirs the same? Type "same" or "different" (Enter to compare later): ')).toLowerCase();
      if (answer === '') return;
      if (answer === 'same') {
        report.pairing.verified = true;
        return;
      }
      if (answer === 'different') {
        await admin(home, 'forget', { peer });
        report.pairing.state = 'rejected';
        throw new SetupError('safety-mismatch', `The safety numbers differ, so someone may have changed the codes. ${peer} was unpaired from this node. Pair again over another channel.`);
      }
    }
  }

  async function choosePairing() {
    const choices = [
      ['none', 'not now'],
      ['invite', 'make a code for the other person'],
      ['accept', 'paste a code they sent you'],
      ...(linkPair ? [['link', 'make a private bu-ble link for the other person'], ['join', 'open a private bu-ble link they sent you']] : [])
    ];
    say();
    say('Pair with another node?');
    choices.forEach(([name, text], index) => say(`  ${index + 1}  ${name.padEnd(7)} ${text}`));
    for (;;) {
      const answer = (await prompter.ask(`Choose 1-${choices.length} (Enter for 1): `)).toLowerCase();
      if (answer === '') return 'none';
      const found = choices.find(([name], index) => answer === name || answer === String(index + 1));
      if (found) return found[0];
    }
  }

  async function pairNodes() {
    const mode = pair ?? (interactive && !values['no-start'] ? await choosePairing() : 'none');
    report.pairing.mode = mode;
    if (mode === 'none') return;
    if (['link', 'join'].includes(mode)) await pairByLink(mode);
    else await pairByCode(mode);
    await verify();
  }

  function adviseOnPairing() {
    const { mode, state, peer, safety, verified } = report.pairing;
    if (mode === 'none' && report.node.created) next(`Pair with ${command('setup --pair invite')} or ${command('setup --pair accept')}.`);
    if (state === 'waiting' && !peer) next(`When you have their reply code, run ${command('accept')}.`);
    if (state === 'waiting' && peer) next(`Send the code back to ${peer}. The nodes connect once they accept it; check with ${command('peers')}.`);
    if (state === 'opening') next(`Check the connection to ${peer} with ${command('doctor')}. Both nodes must be running.`);
    if (safety && !verified && state !== 'rejected') next(`Compare the safety number with ${peer}. If it differs, run ${command(`forget ${peer}`)}.`);
  }

  async function smokeTest() {
    const { peer, state, verified } = report.pairing;
    if (!interactive || !probe || !verified || state !== 'connected') return;
    if (!await yes(prompter, `Send ${peer} a short test message to check that it arrives? Their agent will see it.`)) return;
    const { ok, id } = await probe({ home, peer });
    report.probe = { peer, ok, id };
    say(ok ? `${id} arrived at ${peer}.` : `${id} has not been confirmed by ${peer} yet.`);
    if (!ok) next(`Check the test message with ${command(`delivery --id ${id}`)}.`);
  }

  // --------------------------------------------------------------- clients

  async function addClients() {
    for (const [client, { title, add }] of Object.entries(CLIENTS)) {
      if (!values[client]) {
        if (!interactive || !findCommand(client, env)) continue;
        say();
        say(`${title} can use this node through an MCP server called "${SERVER_NAME}"${client === 'claude' ? ', in all your projects' : ''}. Setup would run:`);
        say(`  ${client} ${[...add, ...serverCommand(home, env)].map(item => (/\s/.test(item) ? `"${item}"` : item)).join(' ')}`);
        if (!await yes(prompter, `Add it to ${title}?`)) continue;
      }
      const result = await registerClient(client, { home, env });
      report.clients.push(result);
      if (result.state === 'added') {
        say(`Added "${SERVER_NAME}" to ${title}. Sessions that are already open need a restart.`);
      } else if (result.state === 'unchanged') {
        say(result.message ?? `${title} already has this server. Nothing was changed.`);
      } else {
        failed(client, Object.assign(new Error(result.message), { code: result.state }));
      }
    }
  }

  // ------------------------------------------------------------------- run

  /** Runs one step. A failure is reported and leaves the steps that do not need it. */
  async function step(name, action) {
    try {
      await (prompter ? Promise.race([prompter.cancelled, action()]) : action());
      return true;
    } catch (error) {
      if (error instanceof Cancelled || error instanceof UsageError) throw error;
      failed(name, error);
      return false;
    }
  }

  // Read before anything is created, so that a missing code changes nothing.
  const codeFromInput = pair === 'accept' && !interactive && !args[0] ? await readCode(input, UsageError) : null;
  if (interactive) prompter = createPrompter({ input, output });
  let stopped = false;
  try {
    const ready = await step('node', prepareNode) && await step('start', startNode);
    if (ready) {
      const paired = await step('pairing', pairNodes);
      if (!paired && !['rejected', 'connected'].includes(report.pairing.state)) report.pairing.state = 'failed';
      adviseOnPairing();
      if (paired) await step('probe', smokeTest);
      await step('clients', addClients);
    }
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    stopped = true;
  } finally {
    prompter?.close();
  }

  const waiting = ['waiting', 'opening'].includes(report.pairing.state) || report.probe?.ok === false;
  report.status = report.errors.length ? 'error' : stopped || waiting ? 'pending' : 'pass';
  if (values.json) {
    output.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    say();
    if (stopped) say(`Setup was stopped. What was done so far is kept; run ${command('setup')} to go on.`);
    else say({ pass: 'Setup is done.', pending: 'Setup is done on this side; the pairing is not finished yet.', error: 'Setup did not finish.' }[report.status]);
    for (const line of report.next) say(`Next: ${line}`);
  }
  // Whatever was still waiting when the person pressed Ctrl+C must not hold the terminal.
  if (stopped && input === process.stdin) setTimeout(() => process.exit(EXIT[report.status]), 200).unref();
  return EXIT[report.status];
}

// The crowstamp command: everything a person does (set up a node, run it, pair,
// reconnect, look at deliveries, run a relay) and the stdio MCP server an
// agent starts. Pairing codes are printed only to the person who asked for
// them and are never written to disk.

import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { formatDoctor, readDoctor, VERSION } from './doctor.js';
import { formatReport, formatResult, formatWhy, linkText, openingNote } from './format.js';
import { connectControl } from './ipc.js';
import { EXIT } from './judge.js';
import { assertNoLeaks } from './privacy.js';
import { CHANGE_ID, DEFAULT_STUN, LABEL, SINCE, STUN_URL } from './protocol.js';
import { relayUrl } from './relay.js';
import { judgeResult, MAX_ATTEMPTS, MAX_OBSERVATION_BYTES, ObservationError, parseObservation, RESULT_KEY } from './result.js';
import { Store, defaultHome } from './store.js';
import { TURN_SERVICES } from './turn.js';
import { formatThread } from './tasks.js';
import { judgeTaskFile } from './after-reports.js';

const HELP = `crowstamp ${VERSION} - exchange messages between AI agents over WebRTC.
Track arrival, inbox reads and the outcomes reported by the receiving agent.

Try locally (two temporary nodes, scripted MCP clients, no account):
  crowstamp demo [--ascii] [--json] [--keep] [--dir <new-folder>]
  crowstamp demo --handoff [--json]  restart, retry and check a SQLite counter (Node 22.13+)

Guided setup:
  crowstamp setup [--label <name>] [--pair none|invite|accept|link|join]
                  [--codex] [--claude] [--no-start] [--no-input] [--json]
                  links require a terminal, use invite/accept for manual codes
  crowstamp probe <peer> [--json]   send a fixed note and wait for an arrival receipt

Set up and run a node (one per person and machine):
  crowstamp init --label <name> [--relay <https-url>] [--stun <stun:host:port> | --no-stun]
             [--turn bu-ble]    STUN is on by default; TURN is off
  crowstamp up                      run the node in this terminal (Ctrl+C stops it)
  crowstamp doctor [--json]         check the node, relay and peer links (0 ready, 2 pending, 3 error)
  crowstamp stop

Pair two nodes (both running; codes go over a channel you trust):
  crowstamp invite                  on the first machine: prints an invite code
  crowstamp accept [code]           on the other machine: prints a reply code
                                (without [code], paste it on standard input)
  crowstamp accept [reply code]     back on the first machine: paired
  crowstamp peers                   peers, link state and safety numbers
  crowstamp forget <peer>           unpair; its records stay on this node and
                                come back if you pair with it again. Once it
                                has sent changes here, a different node with
                                its label cannot pair with this one

Reconnect without a relay:
  crowstamp connect <peer>          prints an offer code; the peer accepts it and
                                sends back an answer code for you to accept

Look at deliveries (exit code 0 pass, 1 fail, 2 pending, 3 error):
  crowstamp status
  crowstamp delivery [--peer <name>] [--id <change>]
  crowstamp why <peer> [--since all|last_link|last_session]

Follow a task (kind task in the send tool):
  crowstamp thread [<change>] [--offset <n>] [--json]   recent tasks or one task with answers
  crowstamp retry <request>                            send the same task again, with a new ID

Check one operation that should be committed once (same exit codes):
  crowstamp result --task <change> [--observed <file>|-] [--revision <key>] [--source <name>]
                                use the first request ID as the operation, include its retries
  crowstamp result <change> [<change> ...] --operation <key> [--observed <file>|-]
               [--revision <key>] [--source <name>]
                                list every change that asked for the operation;
                                the file says what the receiver's store recorded

Other:
  crowstamp config [--relay <https-url> | --no-relay] [--stun default | --stun <url> ... | --no-stun]
               [--turn bu-ble | --no-turn]
  crowstamp relay [--host 127.0.0.1] [--port 8787]   run a reference relay
  crowstamp mcp                     MCP server over stdio for one agent session

Options: --home <dir> (default CROWSTAMP_HOME, then RAVEN_HOME, then ~/.raven), --json, --ascii, --detail`;

const OPTIONS = {
  home: { type: 'string' },
  label: { type: 'string' },
  relay: { type: 'string' },
  'no-relay': { type: 'boolean' },
  stun: { type: 'string', multiple: true },
  'no-stun': { type: 'boolean' },
  turn: { type: 'string' },
  'no-turn': { type: 'boolean' },
  peer: { type: 'string' },
  id: { type: 'string' },
  since: { type: 'string' },
  // "multiple" so that a second value is refused instead of silently replacing the first.
  operation: { type: 'string', multiple: true },
  task: { type: 'string', multiple: true },
  offset: { type: 'string' },
  revision: { type: 'string', multiple: true },
  source: { type: 'string', multiple: true },
  observed: { type: 'string', multiple: true },
  host: { type: 'string' },
  port: { type: 'string' },
  json: { type: 'boolean' },
  ascii: { type: 'boolean' },
  detail: { type: 'boolean' },
  wait: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' }
};

const DEMO_OPTIONS = {
  handoff: { type: 'boolean' },
  dir: { type: 'string' },
  keep: { type: 'boolean' },
  ascii: OPTIONS.ascii,
  json: OPTIONS.json,
  help: OPTIONS.help
};

class UsageError extends Error {}

const print = text => process.stdout.write(`${text}\n`);
const json = value => print(JSON.stringify(value, null, 2));

async function readStdin() {
  if (process.stdin.isTTY) process.stderr.write('Paste the code, then press Enter: ');
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    if (process.stdin.isTTY && text.includes('\n')) break;
  }
  return text.trim();
}

function stunList(values) {
  const list = values.flatMap(value => (value === 'default' ? DEFAULT_STUN : [value]));
  for (const value of list) {
    if (!STUN_URL.test(value)) throw new UsageError('Not a STUN URL: use the form stun:host:port, or "default". For TURN, use --turn.');
  }
  return [...new Set(list)];
}

function turnService(value) {
  if (!Object.hasOwn(TURN_SERVICES, value)) throw new UsageError(`--turn takes the name of a service: ${Object.keys(TURN_SERVICES).join(', ')}.`);
  return value;
}

function oneOf(values, name) {
  if (values[name] && values[`no-${name}`]) throw new UsageError(`Use --${name} or --no-${name}, not both.`);
}

/** Said whenever TURN is turned on, since it changes who carries the packets. */
const TURN_NOTE = 'When two nodes cannot connect directly, their encrypted packets go through the TURN server, which cannot read them.';

const noTurnNote = result => {
  if (result.turn === 'unavailable') print('Note: the TURN service did not answer, so this code only offers a direct connection. To include TURN, try again in a minute.\n');
};

async function admin(home, method, params) {
  const control = await connectControl(home, 'admin');
  try {
    return await control.call(method, params);
  } finally {
    control.close();
  }
}

const RESULT_USAGE = 'Usage: crowstamp result <change> [<change> ...] --operation <key> [--observed <file>|-] [--revision <key>] [--source <name>] [--json] [--ascii]\n   or: crowstamp result --task <change> [--observed <file>|-] [--revision <key>] [--source <name>] [--json]';

/** Reads the one observation file an operator named. Errors never repeat its path or content. */
async function readObservation(file) {
  if (file === '-' && process.stdin.isTTY) throw new UsageError('--observed - reads standard input: pipe the observation into it.');
  const parts = [];
  let size = 0;
  try {
    for await (const part of file === '-' ? process.stdin : createReadStream(file)) {
      size += part.length;
      if (size > MAX_OBSERVATION_BYTES) break;
      parts.push(part);
    }
  } catch (error) {
    throw new ObservationError(`Could not read the observation${/^[A-Z_]{1,40}$/.test(error.code) ? ` (${error.code})` : ''}.`);
  }
  if (size > MAX_OBSERVATION_BYTES) throw new ObservationError('The observation is larger than 1 MiB.');
  return parseObservation(Buffer.concat(parts));
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Wait for a link newer than `after`: pairing again or reconnecting replaces an open one. */
async function waitForLink(home, peer, seconds, after = 0) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const peers = await admin(home, 'peers');
    const found = peers.find(item => item.name === peer);
    if (found?.link.state === 'open' && found.link.gen > after) return found.link;
    await sleep(250);
  }
  return null;
}

const commands = {
  async setup(options) {
    const { runSetup } = await import('./setup.js');
    const { pairViaLink, probe } = await import('./pair-link.js');
    return runSetup({ ...options, admin, waitForLink, stunList, turnService, oneOf, UsageError, probe,
      linkPair: params => pairViaLink({ ...params, admin, waitForLink }) });
  },

  async probe({ home, values, args }) {
    if (args.length !== 1 || !LABEL.test(args[0]) || Object.keys(values).some(key => !['home', 'json'].includes(key))) {
      throw new UsageError('Usage: crowstamp probe <peer> [--json]');
    }
    const { probe } = await import('./pair-link.js');
    const result = await probe({ home, peer: args[0] });
    if (values.json) json(result);
    else print(`${result.id} to ${result.peer}: ${result.ok ? 'arrived' : 'waiting for arrival'}. See "crowstamp delivery --id ${result.id}".`);
    return result.ok ? EXIT.pass : EXIT.pending;
  },

  async demo({ values, args }) {
    if (values.handoff) {
      if (args.length || values.keep || values.dir !== undefined || values.ascii) throw new UsageError('Usage: crowstamp demo --handoff [--json]');
      const { runHandoff } = await import('./handoff-demo.js');
      return runHandoff(values);
    }
    if (args.length) throw new UsageError('Usage: crowstamp demo [--ascii] [--json] [--keep] [--dir <new-folder>]');
    const { runDemo } = await import('./demo.js');
    return runDemo(values);
  },

  async init({ home, values }) {
    if (!values.label || !LABEL.test(values.label)) throw new UsageError('Give the node a name: --label <name> (lowercase letters, digits, dashes).');
    const store = new Store(home);
    oneOf(values, 'stun');
    const stun = values['no-stun'] ? [] : stunList(values.stun ?? ['default']);
    const turn = values.turn ? turnService(values.turn) : null;
    const identity = store.init({ label: values.label, relay: values.relay ? relayUrl(values.relay) : null, stun, turn });
    if (values.json) return json({ node: identity.label, home: store.home });
    print(`Created Crowstamp node "${identity.label}" in ${store.home}`);
    if (stun.length) print(`STUN is on (${stun.join(', ')}): the server sees this machine's public address, never a change. Turn it off with "crowstamp config --no-stun".`);
    if (turn) print(`TURN is on (${turn}). ${TURN_NOTE}`);
    print('Next: run "crowstamp up", then pair with "crowstamp invite" or "crowstamp accept".');
    return EXIT.pass;
  },

  async config({ home, values }) {
    const store = new Store(home);
    const { config } = store.load();
    for (const name of ['relay', 'stun', 'turn']) oneOf(values, name);
    if (values.relay) config.relay = relayUrl(values.relay);
    if (values['no-relay']) config.relay = null;
    if (values.stun) config.stun = stunList(values.stun);
    if (values['no-stun']) config.stun = [];
    if (values.turn) config.turn = turnService(values.turn);
    if (values['no-turn']) config.turn = null;
    store.saveConfig(config);
    if (values.json) return json(config);
    print(`relay: ${config.relay ?? 'none'}`);
    print(`stun: ${config.stun.length ? config.stun.join(', ') : 'none'}`);
    print(`turn: ${config.turn ?? 'none'}`);
    if (values.turn) print(TURN_NOTE);
    print('Restart the node ("crowstamp stop", then "crowstamp up") for changes to take effect.');
    return EXIT.pass;
  },

  async up({ home, values }) {
    const { CrowstampNode } = await import('./node.js');
    const node = new CrowstampNode(home);
    await node.start();
    const name = id => node.peers.get(id)?.label ?? 'a peer';
    node.on('event', event => {
      if (values.json) return;
      const lines = {
        paired: () => `paired with ${name(event.peer)}`,
        'link-open': () => `link ${event.link} to ${name(event.peer)} open`,
        'link-closed': () => `link ${event.link} to ${name(event.peer)} closed (${event.reason})`,
        'link-failed': () => `connection to ${name(event.peer)} failed (${event.reason})`,
        'reconnect-scheduled': () => `retrying ${name(event.peer)} in ${event.delayMs / 1000}s`,
        'reconnect-attempt': () => `reconnecting to ${name(event.peer)} via relay (${event.role})`,
        arrived: () => (event.dup ? `${event.change} arrived again from ${name(event.peer)}: duplicate skipped` : `${event.change} arrived from ${name(event.peer)}`),
        'session-start': () => `agent session ${event.session} started`,
        'session-end': () => `agent session ${event.session} ended (${event.reason})`,
        'peer-checkpoint': () => `${name(event.peer)}'s agent checkpoint in session ${event.session}: ${event.unread.length} unread, ${event.unhandled.length} unhandled of yours`,
        'frame-rejected': () => `rejected a message from ${name(event.peer)} (${event.reason})`,
        'internal-error': () => `internal error on the link to ${name(event.peer)} (${event.place}: ${event.code})`
      };
      if (lines[event.kind]) print(`${new Date(event.at).toTimeString().slice(0, 8)}  ${lines[event.kind]()}`);
    });
    node.on('relay-ignored', count => {
      if (!values.json && /^10*$/.test(String(count))) print(`${new Date().toTimeString().slice(0, 8)}  ignored ${count} relay message(s) that were not from a paired peer`);
    });
    node.on('turn-error', () => {
      if (!values.json) print(`${new Date().toTimeString().slice(0, 8)}  no TURN credentials from ${node.config.turn}; trying direct connections only`);
    });
    const peers = [...node.peers.values()].map(peer => peer.label);
    print(`crowstamp · ${node.self.label} is up. Relay: ${node.config.relay ? 'on' : 'off'}. STUN: ${node.config.stun?.length ? 'on' : 'off'}. TURN: ${node.config.turn ? 'on' : 'off'}. Peers: ${peers.length ? peers.join(', ') : 'none yet'}.`);
    const quit = async () => {
      await node.stop();
      process.exit(0);
    };
    process.once('SIGINT', quit);
    process.once('SIGTERM', quit);
    node.once('stopped', () => setTimeout(() => process.exit(0), 50));
    return new Promise(() => {});
  },

  async stop({ home }) {
    await admin(home, 'stop');
    print('Stopping the node.');
    return EXIT.pass;
  },

  async invite({ home, values }) {
    const result = await admin(home, 'invite');
    if (values.json) return json(result);
    noTurnNote(result);
    print(`Invite from ${result.node}, valid for ${result.expiresInMinutes} minutes. Send it to the person you are pairing with,`);
    print('over a channel you trust. It holds this machine\'s network addresses, so do not post it publicly.');
    print('');
    print(result.code);
    print('');
    print('They run "crowstamp accept" with it and send you back a reply code, which you accept the same way.');
    return EXIT.pass;
  },

  async accept({ home, values, args }) {
    const code = args[0] ?? await readStdin();
    if (!code) throw new UsageError('Give the code as an argument or on standard input.');
    const before = new Map((await admin(home, 'peers')).map(peer => [peer.name, peer.link.gen ?? 0]));
    const result = await admin(home, 'accept', { code });
    if (result.kind === 'paired' || result.kind === 'connecting') {
      const waitSeconds = values.wait === undefined ? 20 : Number(values.wait);
      const link = waitSeconds > 0 ? await waitForLink(home, result.peer, waitSeconds, before.get(result.peer) ?? 0) : null;
      if (values.json) return json({ ...result, link });
      if (result.kind === 'paired') {
        print(`Paired with ${result.peer}. Safety number: ${result.safety}`);
        print(`Compare it with ${result.peer} over the phone or in person: if it differs, someone changed the codes.`);
      }
      const note = link ? null : openingNote(result.peer, (await admin(home, 'peers')).find(peer => peer.name === result.peer)?.link);
      print(link ? `Connected: link ${link.gen} to ${result.peer} is open.` : note ? `${note} See "crowstamp peers".` : `Not connected to ${result.peer} yet. Both nodes must be running and able to reach each other; see "crowstamp peers".`);
      if (!link && !note && !(await admin(home, 'status')).turn) print('If both are running, a network may be blocking direct connections. TURN can help: run "crowstamp config --turn bu-ble" on both sides, restart both nodes and connect again.');
      return EXIT.pass;
    }
    if (values.json) return json(result);
    noTurnNote(result);
    if (result.kind === 'reply') {
      print(`Paired with ${result.peer} on this side. Safety number: ${result.safety}`);
      print(`Send this reply code back to ${result.peer}. It holds this machine's network addresses.`);
    } else {
      print(`Answer for ${result.peer}. Send it back so they can accept it.`);
    }
    print('');
    print(result.code);
    return EXIT.pass;
  },

  async connect({ home, values, args }) {
    const peer = args[0] ?? values.peer;
    if (!peer) throw new UsageError('Name the peer: crowstamp connect <peer>');
    const result = await admin(home, 'connect', { peer });
    if (values.json) return json(result);
    noTurnNote(result);
    print(`Offer for ${result.peer}, valid for ${result.expiresInMinutes} minutes. Send it to ${result.peer}; they run "crowstamp accept" and send back an answer.`);
    print('');
    print(result.code);
    return EXIT.pass;
  },

  async forget({ home, values, args }) {
    const peer = args[0] ?? values.peer;
    if (!peer) throw new UsageError('Name the peer: crowstamp forget <peer>');
    const result = await admin(home, 'forget', { peer });
    if (values.json) return json(result);
    print(`Forgot ${result.peer}: this node no longer accepts codes or connections from it, and its changes are hidden from agents and reports.`);
    print(`Nothing was deleted from the logs. Pair with ${result.peer} again ("crowstamp invite") to bring its records back.`);
    print(`If ${result.peer} sent changes to this node, a different node called "${result.peer}" cannot pair with it: change IDs carry the label. That node needs another label.`);
    return EXIT.pass;
  },

  async peers({ home, values }) {
    const peers = await admin(home, 'peers');
    if (values.json) return json(peers);
    if (!peers.length) print('No peers yet. Pair with "crowstamp invite" or "crowstamp accept".');
    for (const peer of peers) {
      const session = peer.session ? `agent session ${peer.session.gen}${peer.session.active ? ' active' : ''}` : 'no agent session seen';
      print(`${peer.name.padEnd(16)} ${linkText(peer.link, peer.frameOrder).padEnd(28)} ${session.padEnd(26)} safety ${peer.safety}${peer.tasks === false ? '  legacy peer (no task retries)' : ''}`);
    }
    for (const peer of peers) {
      const note = openingNote(peer.name, peer.link);
      if (note) print(note);
    }
    return EXIT.pass;
  },

  async doctor({ home, values, args }) {
    if (args.length || Object.keys(values).some(key => !['home', 'json', 'ascii'].includes(key))) {
      throw new UsageError('Usage: crowstamp doctor [--home <dir>] [--json]');
    }
    const report = await readDoctor(home);
    if (values.json) json(report);
    else print(formatDoctor(report));
    return EXIT[report.status];
  },

  async status({ home, values }) {
    const status = await admin(home, 'status');
    if (values.json) return json(status);
    print(`crowstamp · ${status.node}   relay ${status.relay ? 'on' : 'off'}   STUN ${status.stun ? 'on' : 'off'}   TURN ${status.turn ? 'on' : 'off'}   agent sessions ${status.agentSessions}`);
    print(`peers: ${status.peers.length ? status.peers.map(peer => `${peer.name} (${linkText(peer.link, peer.frameOrder)})`).join(', ') : 'none'}`);
    print(`inbox: ${status.inbox.unread} unread`);
    print(`sent: ${status.sent.fail} fail · ${status.sent.pass} pass · ${status.sent.pending} pending`);
    for (const peer of status.peers) {
      const note = openingNote(peer.name, peer.link);
      if (note) print(note);
    }
    return EXIT.pass;
  },

  async delivery({ home, values }) {
    const report = await admin(home, 'delivery', { peer: values.peer, id: values.id });
    if (values.json) json(report);
    else print(formatReport(report, { ascii: values.ascii, detail: values.detail }));
    return EXIT[report.status];
  },

  async why({ home, values, args }) {
    const peer = args[0] ?? values.peer;
    if (!peer) throw new UsageError('Name the peer: crowstamp why <peer>');
    const since = values.since ?? 'all';
    if (!SINCE.includes(since)) throw new UsageError(`--since is one of ${SINCE.join(', ')}.`);
    const why = await admin(home, 'why', { peer, since });
    if (values.json) json(why);
    else print(formatWhy(why, { ascii: values.ascii, detail: values.detail }));
    return EXIT[why.status];
  },

  async thread({ home, values, args }) {
    const offset = values.offset ?? '0';
    if (args.length > 1 || (args.length && !CHANGE_ID.test(args[0])) || !/^\d{1,9}$/.test(offset) ||
        Object.keys(values).some(key => !['home', 'json', 'offset'].includes(key))) {
      throw new UsageError('Usage: crowstamp thread [<change>] [--offset <n>] [--json]');
    }
    const result = assertNoLeaks(await admin(home, 'thread', { id: args[0], offset: Number(offset) }));
    if (values.json) json(result);
    else print(formatThread(result));
    return EXIT.pass;
  },

  async retry({ home, values, args }) {
    if (args.length !== 1 || !CHANGE_ID.test(args[0]) || Object.keys(values).some(key => !['home', 'json'].includes(key))) {
      throw new UsageError('Usage: crowstamp retry <request> [--json]');
    }
    const result = assertNoLeaks(await admin(home, 'retry', { id: args[0] }));
    if (values.json) json(result);
    else print(`Task ${result.task}, new attempt ${result.id} to ${result.to}: ${result.state}.${result.note ? ` ${result.note}` : ''}`);
    return EXIT.pass;
  },

  async result({ home, values, args }) {
    const allowed = ['home', 'json', 'ascii', 'operation', 'revision', 'source', 'observed', 'task'];
    const ids = [...new Set(args)];
    if ((!ids.length && !values.task) || Object.keys(values).some(key => !allowed.includes(key))) throw new UsageError(RESULT_USAGE);
    if (ids.length > MAX_ATTEMPTS || !ids.every(id => CHANGE_ID.test(id))) throw new UsageError(`List 1-${MAX_ATTEMPTS} changes by ID, such as seoul#1.`);
    const given = (name, pattern, what) => {
      const [value = null, ...more] = values[name] ?? [];
      if (more.length) throw new UsageError(`Give --${name} once.`);
      if (value !== null && pattern && !pattern.test(value)) throw new UsageError(`--${name} takes ${what}.`);
      return value;
    };
    const key = '1-64 letters, digits, ".", "_", ":", "#" or "-"';
    const operation = given('operation', RESULT_KEY, key);
    const revision = given('revision', RESULT_KEY, key);
    const source = given('source', LABEL, 'the short name the observation gives its source');
    const file = given('observed');
    const task = given('task', CHANGE_ID, 'a task message ID');
    if (task !== null) {
      if (operation !== null || ids.length) throw new UsageError(RESULT_USAGE);
      const control = await connectControl(home, 'admin');
      try {
        const facts = () => control.call('task-attempts', { id: task });
        const before = await facts();
        const observation = file === null ? null : await readObservation(file);
        const after = file === null ? before : await facts();
        const report = assertNoLeaks(judgeTaskFile(before, after, { revision, source, observation }));
        if (values.json) json(report);
        else print(formatResult(report, { ascii: values.ascii }));
        return EXIT[report.status];
      } finally {
        control.close();
      }
    }
    if (operation === null) throw new UsageError(`Name the operation as the receiver's store records it.\n${RESULT_USAGE}`);
    const observation = file === null ? null : await readObservation(file);
    let facts;
    try {
      facts = await admin(home, 'attempts', { ids });
    } catch (error) {
      if (error.code !== 'forbidden') throw error;
      throw new Error('The running node is older than this command. Restart it with "crowstamp stop", then "crowstamp up".');
    }
    const report = assertNoLeaks(judgeResult({ ...facts, operation, revision, source, observation }));
    if (values.json) json(report);
    else print(formatResult(report, { ascii: values.ascii }));
    return EXIT[report.status];
  },

  async relay({ values }) {
    const { createRelay } = await import('./relay.js');
    const host = values.host ?? '127.0.0.1';
    const port = Number(values.port ?? 8787);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port is a number from 0 to 65535.');
    const server = createRelay();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    print(`Crowstamp relay listening on port ${server.address().port} (${host === '127.0.0.1' || host === 'localhost' ? 'this machine only' : 'network'}).`);
    print('It keeps sealed reconnection messages for two minutes and never sees changes. Put it behind https to use it between machines.');
    const quit = () => server.close(() => process.exit(0));
    process.once('SIGINT', quit);
    process.once('SIGTERM', quit);
    return new Promise(() => {});
  },

  async mcp({ home }) {
    const { serveCrowstamp } = await import('./mcp.js');
    serveCrowstamp({ home });
    return new Promise(() => {});
  }
};

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    const options = argv[0] === 'demo' ? DEMO_OPTIONS : argv[0] === 'setup'
      ? { ...OPTIONS, ...(await import('./setup.js')).SETUP_OPTIONS } : OPTIONS;
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${HELP}\n`);
    return EXIT.usage;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    print(VERSION);
    return EXIT.pass;
  }
  const [command, ...args] = positionals;
  if (!command || values.help || command === 'help') {
    print(HELP);
    return command || values.help ? EXIT.pass : EXIT.usage;
  }
  const run = Object.hasOwn(commands, command) && commands[command];
  if (command === 'demo' && argv[0] !== 'demo') {
    process.stderr.write('Pass demo options after "crowstamp demo".\n');
    return EXIT.usage;
  }
  if (!run) {
    process.stderr.write(`Unknown command "${command}".\n\n${HELP}\n`);
    return EXIT.usage;
  }
  try {
    const code = await run({ home: values.home ?? defaultHome(), values, args });
    return typeof code === 'number' ? code : EXIT.pass;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n`);
      return EXIT.usage;
    }
    if (error.code === 'forbidden' && (command === 'thread' || command === 'retry' || (command === 'result' && values.task))) {
      process.stderr.write('crowstamp: Restart the running node with Crowstamp 0.5.0 or later to use task commands.\n');
    } else if (error.code === 'closed' && command === 'retry') {
      process.stderr.write('crowstamp: The node may have stored the retry. Check thread and delivery after restart before trying again.\n');
    } else process.stderr.write(`crowstamp: ${error.message}\n`);
    return EXIT.error;
  }
}

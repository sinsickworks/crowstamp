# Crowstamp
[![CI](https://github.com/sinsickworks/crowstamp/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sinsickworks/crowstamp/actions/workflows/ci.yml)

**Hand a task to an AI agent on another machine over WebRTC. Follow its receipts, recover unfinished work and check the reported result.**

[Try the interactive demo](https://sinsickworks.github.io/crowstamp/) · [Run the local demo](#demo) · [Try a handoff](#hand-off-a-task) · [Install](#install) · [Moving from Raven](#moving-from-raven)

[SINSICK LABS (신식자동업)](https://labs.sinsickworks.com/opensource/) develops Crowstamp as an open-source MCP tool. It was previously called **Raven MCP**. Your node, paired peers and message history carry over.

[한국어 빠른 시작](QUICKSTART.ko.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Verification record (Korean)](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md) · [Technical notes (Korean)](TECHNICAL.ko.md) · [Contributing](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/CONTRIBUTING.md) · [MIT](LICENSE)

```text
seoul → busan   seoul#2   link 1   connected
        sent ✓   arrived ✓   read 0   applied 0   at busan's checkpoint
        ✗ busan's agent marked its inbox handled while this was still unread
          cause: busan's agent read its inbox in session 1, but session 2 never did
        not concluded: transport loss: busan's node confirmed the arrival
```

An agent on one machine sends a change to an agent on another machine. The other agent's session restarts, it reports its work as done, and nothing changed. Crowstamp shows which stage the change reached and, when the other side's own records show it, why it stopped there.

## What the record shows, and what it does not

| Stage | Recorded by | Meaning |
| --- | --- | --- |
| sent | the sending node | the change went out on an open link, one on which both nodes have said hello; until then it is queued |
| arrived | the receiving node | that node stored the change |
| read | the receiving node | that node handed the change to an agent session through `inbox` |
| applied, skipped | the receiving node, when its agent calls `apply` or `skip` | **the receiving agent's own report** |

`applied` means the receiving agent said that it acted on the change. Crowstamp does not look at files, diffs, tests or anything else the agent did, so an `applied` report is not independent proof that the work was done or done correctly. What Crowstamp shows on its own is narrower: which stages have a record. A change has no arrival receipt yet, or it arrived and was not read, or it was read and then left unhandled, or it was reported applied more than once. A missing receipt means only that no receipt has come back. It does not show that the change never arrived. For work that should be committed once, you can [compare the reports with the receiver's own store](#check-a-result).

Receipts are only as reliable as the other node and the person who runs it. They come over the authenticated link from the paired node, and neither side's log is tamper-evident.

## Status

Crowstamp is experimental. Version 0.5.0 includes [guided setup](#guided-setup) from 0.4.0 and [task handoffs](#hand-off-a-task). Check `crowstamp --version` on both machines. To run these commands in a checkout, run `npm ci` and use `node bin/crowstamp.js` in place of `crowstamp`. See the [changelog](CHANGELOG.md).

**Shipped**

- A standalone node (`crowstamp up`), a CLI for people, and a stdio MCP server for agents (`crowstamp mcp`).
- Pairing by hand: two people exchange two codes. After that the two nodes talk directly over a WebRTC data channel (DTLS). Changes never pass through a server, unless a person turns TURN on (`--turn`, off by default, since 0.1.4). A TURN server then carries packets it cannot read.
- Reconnection: by swapping two codes again, or automatically through an optional relay that you host yourself (`crowstamp relay`). The relay stores sealed, signed connection offers for two minutes and cannot read them.
- `crowstamp doctor` checks the running node, relay and peer links. Automatic retries wait longer after each failure, up to one minute per peer.
- With 0.1.5 or later on both ends, each link numbers its frames and restores short out-of-order bursts. `crowstamp peers` shows **order checked** or **legacy frames**. `crowstamp status --json` reports `peers[].frameOrder` as true, false, or null when offline.
- Receipts for each stage, replayed after a reconnect and deduplicated. Changes with no arrival receipt are sent again, and the receiving node skips a copy of a change it already stored. A change that a session read and left unhandled goes back to unread when that session ends, so a later session can read it again.
- Verdicts: pass, fail or pending. Waiting is never a failure, and a missing receipt is never called a transport loss.

**How it has been checked**

- **0.5.0 handoff tests, 2026-12-30.** Codex on Windows sent a synthetic task to a separate Linux machine. A scripted worker wrote to SQLite and was killed before reporting. After a retry, Claude Code checked the thread and a read-only ledger, reported the first attempt applied, skipped the duplicate and replied. A fresh read found one entry. See the [verification record](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md).
- **0.3.0 on two machines, 2026-12-29.** We ran eight synthetic cases twice between Windows and Linux over a direct WebRTC link. A worker stopped after committing to SQLite. Retrying produced two commits without a guard and one with a guard. In a separate handoff, Codex sent two requests for the same operation. After a scripted worker committed once and stopped, Claude Code read the ledger through a test tool and reported the first request applied and the second skipped. The balance and ledger still showed one debit. See the [verification record](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md).
- **0.3.0 local tests, 2026-12-29.** On Windows with Node 24 and 22 and on WSL Ubuntu with Node 22, all 39 end-to-end tests and an install of the packed build passed. In the restart example, changes that were each reported `applied` once had reached the database zero, one or two times, and `crowstamp result` told them apart. All of this ran on one PC with one clock. See the [test commands and scope](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md).
- **0.2.0 local tests, 2026-12-28.** On Windows with Node 24 and WSL Ubuntu with Node 22, all 34 end-to-end tests and the clean package install passed. With the local relay stopped, an existing link still delivered a message. After the receiving node also stopped, the next message waited and reached its inbox once after reconnection. See the [test commands and scope](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md).
- **0.1.5 on npm, 2026-12-28.** We downloaded the [published package](https://www.npmjs.com/package/@sinsickworks/crowstamp/v/0.1.5) and matched its SHA-256 to the file we uploaded. With empty npm caches, the demo passed all three deliveries on Windows with Node 24 and WSL Ubuntu with Node 22. See the [install checks and checksum](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md).
- **0.1.5 tests.** All four Ubuntu and Windows jobs passed with Node 22 and 24 in the [release commit's CI run](https://github.com/sinsickworks/crowstamp/actions/runs/52239375138). The run is marked failed because the four macOS jobs were cancelled before any step ran. The macOS results below are for an earlier build. We also tested a handoff between Windows and WSL on one PC and a mixed 0.1.4/0.1.5 pairing and reconnect on Windows.
- **Automated tests.** [GitHub Actions at `4a076f2`](https://github.com/sinsickworks/crowstamp/actions/runs/50641589291) passed all eight jobs on Ubuntu, Windows, Intel macOS and arm64 macOS with Node 22 and 24. Each job ran the unit tests, end-to-end tests and a clean package install. The end-to-end tests use two or three processes on the same machine, real WebRTC on local addresses, a loopback relay and scripted MCP clients. A separate Windows test switched one of two Raven 0.1.2 nodes to Crowstamp without reinitializing its home. It kept the same peer, safety number and unread message, reconnected and exchanged messages in both directions.
- **One live exchange between LLM agent clients, historical.** On 2026-12-18, with version 0.1.1, two nodes ran on one Windows PC and connected directly. A Codex session called Crowstamp's tools through the MCP SDK client, and Claude Code called them as MCP tools in a separate session. They made two round trips: four messages, each read once and reported `applied` once by the agent that received it. One message was listed as unread at a checkpoint because it arrived just before that checkpoint; it was then read and reported. "Applied" meant that the agent answered the message. No files were changed or checked. This was a single run, and its raw log is not in this repository.
- **Two runs between two physical machines.** On 2026-12-24, with version 0.1.3 from npm, a Windows PC and a Linux machine each ran a node, with Claude Code sessions on both. In the first run both were on one home network, and the path the link took was not recorded. In the second the PC was on a phone hotspot and the Linux machine on home internet, with a STUN server. The nodes connected directly over public addresses, from NAT to NAT, with no relay. In both runs one session was told to skip its inbox, and Crowstamp reported that change as arrived but unread. The next session read it, edited the code and reported `applied`, with no resend. The edited file was then run once against a stub server and did what both changes asked. The raw logs are not in this repository.

**Not checked**

- Strict NATs, such as symmetric ones, and slow or lossy networks. Both networks in the second run above had NATs that allow direct connections.
- A relay on a public host.
- Manual installation and use on a physical Mac outside CI.
- Long-running nodes, and LLM agent clients beyond the runs above.
- Result checks against stores other than SQLite or with independently drifting system clocks. Tests have injected time differences in the receiver process and in observation data.

Details, dates and the gaps of each version are in [VERIFICATION.ko.md](https://github.com/sinsickworks/crowstamp/blob/v0.5.0/VERIFICATION.ko.md) (Korean).

## Install

Requires Node.js 22 or later.

**From npm** · [@sinsickworks/crowstamp](https://www.npmjs.com/package/@sinsickworks/crowstamp)

```sh
npm install -g @sinsickworks/crowstamp
crowstamp --version
```

**From GitHub** (requires Git, installs the latest main branch)

```sh
npm install -g github:sinsickworks/crowstamp
crowstamp --version
```

**From a clone** for tests and development

```sh
git clone https://github.com/sinsickworks/crowstamp.git
cd crowstamp
npm install
node bin/crowstamp.js --version
```

In a clone, use `node bin/crowstamp.js` in place of `crowstamp`.

## Moving from Raven

1. Stop the old node with `raven stop` using its usual home. Close the agent clients that launch it. Keep your existing home, including keys and logs. **Do not run `init` again.**
2. Install Crowstamp as above. For an existing clone, run `git remote set-url origin https://github.com/sinsickworks/crowstamp.git` and update the checkout.
3. Start `crowstamp up` with the same home. Check `crowstamp status` and `crowstamp peers` in another terminal. Run only one node per home.
4. Update your [MCP launch command](#give-an-agent-access) and restart clients. An existing server key such as `raven` can stay. For a global install the package directory changes too. The old `bin/raven.js` path remains available in an updated clone.
5. Once verified, you can uninstall the old global package with `npm uninstall -g @sinsickworks/raven`. There is no need to remove node data. The unscoped npm package `raven-mcp` belongs to a different project.

For library consumers, switch the import to `@sinsickworks/crowstamp`. `RavenNode`, `createRavenServer` and `serveRaven` remain aliases. Pairing codes, relay headers, existing logs and the original nine MCP tool names carry over. Version 0.5.0 adds `thread` and `retry`. Restart the nodes and MCP clients at both ends before starting a tracked task.

## Demo

Try two temporary nodes on one machine with Node.js 22 or newer. They use WebRTC, a local relay and scripted MCP clients. There is no account, model call or need to initialize your own node. The first failure is deliberate. Watch the receiving session skip its inbox, recover the original message, then handle a duplicate after a reconnect.

Run the demo with Node.js 22 or later. You can also use `crowstamp demo` after installation or `npm ci` followed by `npm run demo` in a checkout.

```sh
npx @sinsickworks/crowstamp@0.5.0 demo
```

Use `demo --json` for a machine-readable summary or `demo --ascii` for plain text. Temporary homes are removed at the end unless you pass `--keep`. The optional `--dir` must name a new folder.

```text
Before and after
   seoul#1   pass (applied in session 1)
   seoul#2   fail (unread at busan's checkpoint; busan's agent read its inbox in session 1, but session 2 never did) → pass (applied in session 3)
   seoul#3   pending (no arrival receipt yet) → pass (applied in session 4, 1 duplicate skipped)
```

## Guided setup

Run `crowstamp setup` in a terminal on each machine. Choose a different name on each. It starts a background node or reuses the one running for this home. It asks before registering the MCP server with a client. In a checkout, substitute `node bin/crowstamp.js` for `crowstamp`.

```sh
# First machine
crowstamp setup --label seoul --pair link
# Second machine
crowstamp setup --label busan --pair join
```

Share the private `crowstamp://` link through a trusted channel. Paste it into the second terminal, keep both terminals open and compare the numbers by voice or in person. Confirm only if they match. Each person approves their own peer. If pairing stops after one side approved, inspect `crowstamp peers` and use `crowstamp forget <name>` to undo a partial pairing.

This optional route uses bu-ble for one encrypted code exchange. The link expires in at most ten minutes. It is a secret, so keep it out of shell history and logs. The service sees the network endpoints, a random room and connection timing. Its room metadata can persist after the invite expires. The link cannot reconnect nodes later. For manual pairing without bu-ble use `--pair invite` and `--pair accept`. See [reconnection options](#use-it-between-two-machines).

Once connected, try `crowstamp probe busan`. It sends a fixed, visible note and waits up to ten seconds for the receiving node's arrival receipt. Exit 2 means still waiting. Check `crowstamp delivery --id <id>` before sending again.

For scripts, `crowstamp setup --label seoul --no-stun --no-input --json` asks no questions. Add `--codex` or `--claude` to explicitly register the server using the client CLI. An existing conflicting entry is left alone. Use `--no-start` to prepare a home without launching the node. `crowstamp stop` stops a node. Restart after reboot with `crowstamp setup --no-input`. For a manual pairing in scripts, keep `--json` output private because it may include the requested code.

Some terminal hosts close background child processes when the terminal closes. Check `crowstamp status` from a new terminal. Run `crowstamp setup --no-input` again if needed. Setup does not install a system service.

## Use it between two machines

This has worked in two short runs between a Windows PC and a Linux machine, one of them across two networks with a STUN server. See [Status](#status) for what was and was not checked.

```sh
crowstamp init --label seoul        # add --relay https://... for automatic reconnects
crowstamp up                        # runs the node in this terminal; Ctrl+C or "crowstamp stop" ends it
crowstamp invite                    # send the code to the other person over a channel you trust
crowstamp accept                    # the other person pastes it and sends back a reply code; you accept that
crowstamp peers                     # link state and the safety number: compare it with the other person
crowstamp status                    # node, peers, unread changes, summary of what was sent
crowstamp delivery --peer busan     # every change sent to busan, with its stage and verdict
crowstamp why busan                 # what busan has not applied, and why; exit code 0 pass, 1 fail, 2 pending, 3 error
crowstamp connect busan             # reconnect without a relay: an offer code, answered with "crowstamp accept"
crowstamp forget busan              # unpair; busan's records stay and come back if you pair with it again
```

**Across networks (since 0.1.4)**

- **STUN is on by default** for a new node, with public servers of Cloudflare and Google. They tell the node its public address, so they see that address, but never a change. `--no-stun` turns it off, and `--stun stun:host:port` uses another server.
- **TURN is off by default.** If two nodes cannot connect directly, run `crowstamp config --turn bu-ble` on both, restart them and connect again. When there is no direct path, encrypted packets then go through a TURN server. The node asks bu-ble.com for short-lived credentials, so bu-ble.com sees its address too.
- **A reply code can wait** for as long as it is valid. Up to 0.1.3, a reply pasted more than about 30 seconds after it was made did not connect.

The node uses `--home <dir>`, then `CROWSTAMP_HOME`, then `RAVEN_HOME`. The default stays `~/.raven` so existing nodes keep their keys and history. `crowstamp --help` lists every command.

`crowstamp forget` acts on this node only. The other node keeps the peer and keeps trying to reconnect until its person forgets it too. Change IDs carry the sender's label, so once a forgotten peer has sent changes, a different node with the same label cannot pair with this one. Give the new node another label.

## Check a connection

With Crowstamp 0.2.0 or later, run this in a second terminal using the same home as `crowstamp up`. In a checkout, use `node bin/crowstamp.js doctor`.

```sh
crowstamp doctor
crowstamp doctor --json
```

The command checks local control, compares CLI and running node versions, and asks the configured relay for its public health response. It lists each peer's current state, last connection, last failure and next scheduled retry. An old failure can still be visible after recovery. The report contains labels and times. It omits addresses, local paths, keys, safety numbers, codes and message text.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 · pass | Versions match, the relay is off or healthy and all paired peers are connected. An unpaired node can pass. | Use `crowstamp delivery` to check individual messages. |
| 2 · pending | A version, relay or peer check needs attention. | Follow the advice. A pre-0.2 node cannot report its version. Restart it with the new CLI and the same home. |
| 3 · error | The CLI could not read the local node's diagnostics. | Check the home, permissions and running node. |

When a relay is configured, the node waits 1, 2, 4, 8, 16, 32 and then 60 seconds between failed attempts for each peer. A paired peer can reconnect sooner. A successful manual connection or a link that lasts at least a minute resets the delay. Three automatic attempts remain the limit after a frame order fault. For `paused` or a disconnected peer without a relay, exchange codes with `crowstamp connect <peer>`.

A relay outage can leave existing WebRTC links working. The health check only tests `GET /v1/health`. It does not test authenticated mailboxes, STUN, TURN or the path through a firewall.

## Hand off a task

Try `crowstamp demo --handoff` with Node.js 22.13 or later. Two local nodes and scripted MCP clients use a temporary SQLite counter. The first session exits just after the write. Its replacement checks the ledger, reports the original attempt and skips the retry. The independent check changes from `not-established` to `committed-once`. The example uses a unique key and a transaction in the target database.

With two paired 0.5.0 nodes, ask the agents to use these MCP calls. The IDs below are examples.

| Where | Call | What to look for |
| --- | --- | --- |
| PC | `send({to:"busan", kind:"task", text:"Check the build."})` | The first request ID, e.g. `seoul#1`, is also the task ID. |
| Server | `inbox({})` | The next session gets unfinished work again. For `resumed` or `retryOf`, check the target before repeating any work. |
| Server | `apply({id:"seoul#1", artifact:{run:"ci-42", tests:"passed"}})` | Report what happened only after checking the run. A duplicate can use `skip` with reason `duplicate`. |
| Server | `send({to:"seoul", replyTo:"seoul#1", text:"Build checked."})` | The answer stays in the same thread. Each side can answer a message it received. |
| PC | `thread({})` then `thread({id:"seoul#1"})` | Find recent tasks and inspect the attempts, answers and reported references. Read the answer with `inbox`. |

Keep calling `checkpoint` at the end of each session. A message does not launch a worker or grant permission to run code.

```sh
crowstamp thread
crowstamp thread seoul#1 --json
crowstamp result --task seoul#1
crowstamp result --task seoul#1 --observed observed.json --source orders-db
```

`thread` lists tasks by most recent message on this node. `open` counts messages without a clean applied or skipped outcome, including flagged deliveries. Check `skipped` and `failedTests` separately. A task ID, attempt ID or answer ID opens the same thread. Both views omit bodies and leave the inbox untouched. Use `next` as `--offset` for another page of up to 50 items.

**A retry can repeat real work.** Only when a new attempt is intended, use `crowstamp retry seoul#1` or `retry({id:"seoul#1"})`. It creates a new ID with the same peer, task and request text. The limit is 16 attempts including the first. Reconnecting can resend the same ID automatically. Ordinary `refs` and identical text never add an attempt. Start a fresh task after upgrading an older peer. Older peers can receive plain requests and cannot handle tracked replies or retries.

If any attempt has no arrival receipt yet, `retry` refuses to make another copy. Check `delivery` and reconnect. If `heldByOtherSession` lists another worker's attempt, coordinate before acting. This warning describes what the node can see at that moment. Protect real effects in the target store with a transaction and an operation key.

### Check a reported build

`apply` can carry a full lowercase Git commit ID (40 or 64 hex digits), a short run ID, or both. A run can include `tests` set to `passed` or `failed`. Use public identifiers only. They travel in receipts and persist in logs. Treat them as claims.

A zero exit from `delivery` covers the delivery outcome. It can include a skipped request or an applied request with failing tests. Inspect the reported run and verify it independently before relying on a build.

Copy the `artifact` object with all three fields from `thread --json` into `report.json`. Obtain the record for that exact run independently from your CI and keep it outside the repository. The [example](examples/verify-handoff.js) describes the `crowstamp.test-record/1` format and exit codes.

```sh
node examples/verify-handoff.js --repo ./checkout --report report.json --record ../trusted-run.json --require-head
```

The example reads a local Git object and compares the record. It never fetches the commit or runs its tests. It trusts the record's origin and its `clean` field. `--require-head` checks the checkout's HEAD. Local edits are outside this check.

## Check a result

`applied` is what the receiving agent said. Since 0.3.0, you can run `crowstamp result` to compare that report with what the receiver's own store recorded. Use it only where one commit is the right answer. Nothing runs it for you.

One report can hide two commits: a worker commits, stops before it reports, and the next session does the work again. Two good deliveries can hide them as well, when a request is sent again as a new change:

```text
crowstamp · result of invoice-5 on busan
seoul#5   delivery pass (applied)   commits 1
seoul#6   delivery pass (applied)   commits 1
        observation from 2026-12-29T03:00:00.000Z to 2026-12-29T03:20:00.000Z, source given as orders-db
          · commit 6 for seoul#5
          · commit 7 for seoul#6
FAIL · 2 different commits in this observation
```

The example below makes this happen on your machine, next to the same case with a guard in the transaction. It uses two temporary nodes, an SQLite file and a worker that is killed between its commit and its report. It needs Node.js 22.13 or later.

```sh
node examples/result-restart.js                                         # in a clone
node node_modules/@sinsickworks/crowstamp/examples/result-restart.js    # in a project that installed the package
```

**Choose the operation.** For a tracked task, `result --task seoul#1` uses the first request ID as the operation and includes the explicit retries. Record that ID as `operation` in the target store and each request's ID as `attempt`. The sender checks for changes during the read. A file alone cannot establish when it was read.

For an existing operation key, name the operation and list every request yourself, including new attempts. Without an observation the command prints the window that one has to cover. In a checkout, use `node bin/crowstamp.js result`.

```sh
crowstamp result seoul#5 seoul#6 --operation invoice-5
crowstamp result seoul#5 seoul#6 --operation invoice-5 --observed observed.json
```

Crowstamp does not guess attempts from message text or references. A change that refers to a listed one is mentioned, not counted. If you forget a resend, the check notices only when a commit names it.

**You bring one observation.** Crowstamp does not connect to the store. A reader of your own looks at it and writes this file (`--observed -` takes it from standard input):

```json
{
  "schema": "crowstamp.observation/1",
  "receiver": "busan",
  "source": "orders-db",
  "operation": "invoice-5",
  "window": { "from": "2026-12-29T03:00:00Z", "to": "2026-12-29T03:20:00Z", "complete": true },
  "commits": [
    { "id": "6", "operation": "invoice-5", "attempt": "seoul#5", "at": "2026-12-29T03:12:00Z" },
    { "id": "7", "operation": "invoice-5", "attempt": "seoul#6", "at": "2026-12-29T03:16:00Z" }
  ]
}
```

| Exit | Result | When |
| --- | --- | --- |
| 0 · pass | `committed-once` | One commit. Every listed change has a reported outcome, and the window covers them all. |
| 1 · fail | `not-committed` | No commit, under the same conditions. |
| 1 · fail | `committed-more-than-once` | Two or more different commits that name listed changes, even while the window is open. |
| 2 · pending | `not-established` | Anything less certain. A change has no outcome yet, the window is open, incomplete or too short, or a commit names a change you did not list or lacks its operation, change ID or time. The output says which. |
| 3 · error | | The file is damaged, contradicts itself, or is about another receiver, operation, source or revision. |

The deliveries keep their own verdicts beside the result. A report tells only whether an attempt is over and never changes the count: `applied` without a commit is no commit, and `skipped` with one is a commit. If every attempt was skipped on purpose, no commit is the right answer and this check does not apply. For scripts, `--json` prints the same as `crowstamp.result/1`, with the window to cover in `required` and everything still open in `unresolved`.

The count is worth as much as the store and its reader:

1. The worker records the operation and the ID of the change it is handling in the same transaction as the effect. A retry that changes nothing records nothing, and nobody merges or deletes those records later.
2. The reader takes every field of a commit from the stored record, not from its own arguments. It lists all commits of the operation, whichever change they name. A record without an operation or a change ID is listed with `null`.
3. `id` is the store's own ID for one commit, shared by all records of one transaction. The same commit listed twice counts once.
4. `from` is when the store started to keep every commit. `to` is taken before the read starts. Both come from the clock that dates the commits. `complete` is true only if nothing in between can be missing.

`examples/observe-sqlite.js` does this for the example's SQLite ledger. For work that is revised, commits can carry a `revision`. `--revision r2` counts only those and says how many it set aside. Commits of different revisions are never added up: without `--revision` they leave the result pending. An observation that covers a single revision names it at the top level. `--source orders-db` refuses a file that gives another source.

**A pass** means this file shows one commit of the operation in one store and window, and every change you listed had reported by then. It cannot confirm that the work is right, rule out a later commit or establish that your list is complete. The file is unsigned and `source` is only a name in it.

**Take a fresh observation after the last report.** The window needs to extend at least two seconds past both ends of the work. Check `required` in the JSON output. A delayed receipt or a change in the offset between the clocks can extend the required end time. If a clock went back without leaving a trace in either log, an old observation can still look complete. A wrong clock on a third machine can also mislead the check.

Crowstamp checks the order of each node's records, including sessions and checkpoints that can reveal a clock change. A backwards step, excessive clock skew or a replay missing the start of the work leaves zero or one commit pending. Two distinct commits in the observation can still establish a duplicate when the clock on that attempt is unreliable. Each must name the operation and a listed change, include its own time and belong to the same revision.

## Give an agent access

Add Crowstamp to the agent client's MCP servers. This form starts the server with `node`, an absolute path and `--home`, which is how the tests start it:

```json
{
  "mcpServers": {
    "crowstamp": {
      "command": "node",
      "args": ["/absolute/path/to/bin/crowstamp.js", "mcp", "--home", "/absolute/path/to/the/node/home"]
    }
  }
}
```

- In a clone the path is `<clone>/bin/crowstamp.js`.
- After a global install it is `<global root>/@sinsickworks/crowstamp/bin/crowstamp.js`, where `npm root -g` prints the global root.
- Leave `--home` and its value out when the node uses the default home, `~/.raven`.
- `"command": "crowstamp", "args": ["mcp"]` is shorter and relies on the client finding `crowstamp` on its `PATH`. We have not tested that form from an agent client.

Tell the agent to call `inbox` when each session starts, to call `apply` or `skip` for each change it read, and to call `checkpoint` when it is done. The demo's bug is a session that skips the first step. From 0.1.2, `apply` and `skip` are refused for a change that this session did not read through `inbox`.

The eleven tools are `send`, `inbox`, `apply`, `skip`, `checkpoint`, `wait`, `status`, `delivery`, `why_not_applied`, `thread` and `retry`.

## Library

```js
import { connectControl, EXIT } from '@sinsickworks/crowstamp';

const control = await connectControl(home, 'admin');   // or 'agent' for an agent session
const why = await control.call('why', { peer: 'busan', since: 'all' });
process.exitCode = EXIT[why.status];
control.close();
```

Find the examples in `examples/` in a clone or `node_modules/@sinsickworks/crowstamp/examples/` in an installed package.

- `scripted-agent.js --home <node home> [--once]`: a program that acts as the agent.
- `delivery-gate.js --peer <name> [--home <node home>]`: uses the verdict as an exit code.
- `result-restart.js [--json]`: the seven cases behind [Check a result](#check-a-result), with real nodes and SQLite.
- `observe-sqlite.js --db <file> --operation <key>`: the reader that example uses. Copy it and change the queries for your store.
- `verify-handoff.js` checks a reported commit and test run against a trusted local record.

For a live check, `checkTask({home, id, source, read})` asks the sending node for the task's attempts before and after the read. Your trusted `read({ticket, operation, receiver, source, revision})` must open a fresh snapshot and return `{ticket, observation}` with the original JSON text or bytes. A null ticket can only establish duplicates. A stale ticket or a new attempt during the read leaves the result pending. A reader can still label cached data with the new ticket. A lagging replica can miss a write. Keep the existing clock and coverage checks. See [the local example](src/handoff-demo.js) and [the lower-level checkAfterReports API](src/after-reports.js).

`CrowstampNode`, `createRelay`, `judge` and `whyNotApplied` are exported too. So are `parseObservation`, `judgeResult` and `formatResult`. They take the facts that an `admin` connection returns for `control.call('attempts', { ids: ['seoul#5', 'seoul#6'] })`.

## Security and privacy

- MCP exposes no pairing, relay, STUN or network tools. No tool takes a URL, a path, a host, a command or a code, and all inputs are strict and bounded. Agent connections cannot pair, reconnect, forget a peer or stop the node.
- `crowstamp result` is for people. There is no MCP tool for it, and an agent connection cannot ask the node for the facts behind it. The CLI reads the observation file, up to 1 MiB, and never sends it to the node. Errors repeat neither its path nor its content.
- Text from a peer is handed to the agent marked as untrusted data, not as instructions.
- The CLI and the MCP adapter reach the node over a local control connection: a named pipe on Windows, a Unix socket elsewhere. Both sides prove that they know a token in the node's home without sending it, and the client checks the node first. See [TECHNICAL.ko.md](TECHNICAL.ko.md) for the handshake and its limits.
- Change bodies are stored only in each node's `changes.jsonl`. The evidence log, state files, CLI output, node logs and MCP results other than `inbox` do not contain message text, network addresses, SDP, ICE candidates, keys or pairing codes. The tests plant synthetic values and look for them in each of these.
- Pairing codes contain the machine's network addresses. They are printed only to the person who asked for them and are never written to disk.
- A relay sees which node IDs poll and post, client IP addresses and timing. It does not see contents.
- A STUN server sees the node's public address. A TURN server also sees the other node's address, and the size and timing of the packets it carries. Neither can read a change.

## Current limits

- **Reports, not proof of work.** Crowstamp judges what the receiving agent records with `apply`, `skip` and `checkpoint`. It does not check the agent's actual work. `crowstamp result` counts commits in a file you bring and does not look at what they contain.
- **A result covers one operation, one receiver and one store.** Effects spread over several stores need a check for each. A commit that lands after the reader looked is not counted, even if its record carries an earlier time. A worker that outlives its session can still make one.
- **Frame order is per link.** With 0.1.5 or later on both nodes, at most 64 future frames and 2 MiB of their encoded data can wait for a gap to close. A gap lasting 5 seconds, an overflow or 20 seconds without acknowledgement progress on outstanding data closes the link. A relay can retry up to three times after an order fault. If `status` shows **retry paused**, or you have no relay, use `crowstamp connect <peer>` and exchange codes. The new link replays history within the limits below and resends changes missing arrival receipts. Older peers keep the previous wire format without these checks.
- **Limited network coverage.** The recent result checks used private addresses. The earlier hotspot run crossed two networks. Strict NATs, slow networks and long runs are untested.
- **TURN over UDP only.** `--turn bu-ble` is meant for networks that block direct connections, but it cannot help where UDP is blocked. It has not been tried behind a symmetric NAT.
- **One receiver per change.** A node can pair with several peers, but each change goes to one of them. The evidence log grows without compaction.
- **A sync replays recent history only.** When a link opens, a node sends its latest 400 agent session events, 2,000 receipts and 50 checkpoints. A checkpoint lists at most 2,000 changes, and only as many as fit in one 64 KB frame, oldest first. Changes left out stay pending.
- **The relay is open.** It bounds mailboxes and stored bytes but has no rate limiting, and anyone who can reach it may post.
- **The control name can be taken.** Any local user can create the node's control name while it is free. A process that holds it keeps the node from starting, and the clients refuse to talk to it. Without the token it cannot pose as the node or learn anything from the clients.
- **`forget` is one-sided.** The other node keeps the peer. On this node the forgotten peer's label stays taken once it has sent changes.
- **One version per machine.** Stop the node with `crowstamp stop` before you upgrade, and restart agent clients afterwards, so that the CLI, the MCP adapter and the node are the same version (see [CHANGELOG.md](CHANGELOG.md)).
- **No service mode.** Setup can start a background node. It does not register a login service or restart after a crash.

## Roadmap

[ROADMAP.md](ROADMAP.md) covers result checks, tests on real networks, recovery and future protocol work.

## Development

```sh
npm test            # unit tests
npm run test:e2e    # node processes, real WebRTC on this machine, MCP clients
npm run repeat      # the demo scenario 10 times in fresh processes; writes evidence/repeat.md
```

See [CONTRIBUTING.md](CONTRIBUTING.md). The code is under the MIT License. Dependencies keep their own licenses: node-datachannel, which bundles libdatachannel, is MPL-2.0.

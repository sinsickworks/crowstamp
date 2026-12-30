# Changelog

## 0.5.1 (2026-12-30)

- Fixed a Windows setup failure when a Codex or Claude Code command timed out. Setup waits for the client and its command wrapper to close before removing the temporary folder. A timed-out lookup leaves the client's MCP settings alone.

## 0.5.0 (2026-12-30)

- Added tracked tasks. The first request ID follows explicit retries and replies across reconnects and restarts. `crowstamp thread` and the MCP `thread` tool show recent tasks or one thread without reading any messages.
- Added `retry` to the CLI and MCP. It creates a new request and can repeat work. The inbox flags retries and messages returned by earlier sessions. Upgrade and restart both nodes and clients before starting a tracked task.
- Added optional commit IDs and test run reports to `apply`, receipt replay and delivery output. `examples/verify-handoff.js` checks a reported commit against a local repository and an independent test record.
- Added `result --task` and the `checkTask` and `checkAfterReports` library APIs. The sender checks for new attempts during a read. A trusted reader and a complete view of the store are still required.
- Added `crowstamp demo --handoff` for Node.js 22.13 or newer. Two local nodes and SQLite demonstrate how a replacement session can avoid a second write.

## 0.4.0 (2026-12-30)

- Added `crowstamp setup` for guided initialization, background startup, pairing and optional registration with Codex and Claude Code.
- Added one-use bu-ble links with an independent safety number check. Manual codes still work.
- Added `crowstamp probe <peer>` to send a fixed note and check its arrival.

## 0.3.1 (2026-12-29)

### Documentation and regression tests

- Recorded two runs of eight recovery cases and a separate Codex to Claude Code handoff on Windows and Linux using 0.3.0. See the [verification record](https://github.com/sinsickworks/crowstamp/blob/v0.3.1/VERIFICATION.ko.md).
- Added 19 recorded inputs and tests for stale observations, clock differences and resends during a read. Run `node --test test/unit/after-reports.test.js` in a checkout to replay them.
- The npm update contains documentation and version metadata. The node, CLI commands, MCP tools, wire and storage formats, and dependencies are unchanged. The experimental check for a fresh observation lives in the repository only.

## 0.3.0 (2026-12-29)

### Added

- `crowstamp result <change> ... --operation <key> [--observed <file>|-]` checks one operation that should be committed once. You list every change that asked for it and bring an observation of the receiver's store. The result is `committed-once`, `not-committed`, `committed-more-than-once` or `not-established`, with the exit codes used elsewhere. See [Check a result](README.md#check-a-result) for the file format and its limits.
  - Two different commits fail at once. No commit or one commit counts only when every listed change has a reported outcome and the window covers them all. Until then the result is pending and names what is missing.
  - A commit has to carry its own operation, change ID and time. One that does not, or that names a change you did not list, keeps the result pending and is never taken as the second commit. Commits of different revisions are not added up.
  - Files for another receiver, operation, source or revision are refused without quoting either identifier. Files that contradict themselves are refused too.
  - The check uses both nodes' log order and clock offsets. An unreliable clock or a bounded replay missing the beginning of the work leaves zero or one commit pending. Two independently recorded commits can still establish a duplicate.
- `examples/result-restart.js` runs seven cases with two temporary nodes, SQLite and a worker killed between its commit and its report. `examples/observe-sqlite.js` is the reader it uses. Both need Node.js 22.13 or later.
- The library exports `parseObservation`, `judgeResult` and `formatResult`.

### Unchanged

Delivery verdicts and their output, the wire format, pairing, stored data and the nine MCP tools. `applied` is still the receiving agent's own report. There are no new dependencies.

### Upgrading

Stop the node, keep its home and start it with the new version. `crowstamp result` asks an older running node to be restarted. The other node can stay on its version.

## 0.2.0 (2026-12-28)

### Added

- `crowstamp doctor [--json]` checks local control, the running version, relay health and peer links. It reports the last connection, failure and relay attempt, plus the next scheduled retry. It is available to local administrators only.
- Failed connection attempts now leave a reason even before a peer says hello. Relay retries use independent waits per peer, starting at one second and doubling to a maximum of one minute. Failure and retry history survives a restart. Live timers start fresh.

### Fixed

- A failed relay answer now releases the connecting link promptly. If the relay loses a response after both peers have already connected, the link stays open.

### Upgrading

Stop the previous node, keep its home, and start it with the updated CLI. A 0.2.0 CLI can show basic status for a running 0.1.5 node, with unknown version and a restart hint. The wire format, nine MCP tools and three-attempt limit after a frame order fault stay the same.

## 0.1.5 (2026-12-28)

### Added

- `crowstamp demo` runs two temporary local nodes and scripted MCP clients from the installed package. It demonstrates an unread handoff, recovery and a lost receipt. The MCP client is now a runtime dependency.
- Two 0.1.5 peers negotiate per-link frame numbers and cumulative acknowledgements. Reordered data waits up to five seconds within a 64-frame, 2 MiB window. A stalled final frame is detected even if the link goes quiet.
- Order faults close the affected link and record the reason. The next link syncs receipts and resends unconfirmed changes. After three automatic recovery attempts, use `crowstamp connect <peer>` if retries pause.
- `peers` and `status` show whether frame order is checked. A peer running 0.1.4 or earlier keeps the legacy format. Pairing, stored data and the nine MCP tools remain compatible.

### Upgrading

Stop the node before replacing the package, keep the same home and start it again. Restart MCP clients. Update both peers to enable order checks. A link acknowledgement does not verify work performed by an agent.

## 0.1.4 (2026-12-24)

### Fixed

- A reply code pasted more than about 30 seconds after it was made never connected, although an invite says it is valid for 30 minutes. The answer code of `crowstamp connect` had the same problem. The WebRTC library gives the answering side about 30 seconds and then closes the connection for good. Seen with the published 0.1.3 on one machine: 28 seconds worked, 35 did not.
  - A node that answers a code carried by a person now lets the other side start the DTLS handshake. If an attempt fails before the other side got through, it starts another with the same certificate, ICE credentials and port, until the code expires. The certificate is made for that one link and kept in memory only.
  - Only the answering node needs this version. Answers through a relay arrive at once and work as before.

### Added

- `--turn bu-ble` for `crowstamp init` and `crowstamp config`, and `--no-turn`. It is off by default. When two nodes cannot connect directly, their encrypted packets go through the TURN server, which cannot read them. The node asks bu-ble.com for short-lived credentials when it makes a connection, and keeps them in memory only. Without credentials it tries a direct connection and says so.
  - Turn it on for both nodes. A reply pasted late did not connect with TURN on the answering side only, or when both nodes could use nothing but each other's TURN addresses, because the answering side's TURN address changes when an attempt starts over.
  - TURN over UDP only: the WebRTC library in use has no TURN over TCP or TLS. A network that blocks UDP still cannot connect.

### Changed

- A new node uses public STUN servers of Cloudflare and Google unless `init` gets `--stun` or `--no-stun`. They see the machine's public address, never a change. Existing nodes keep their settings; `crowstamp config --stun default` turns the same servers on.
- `crowstamp status`, the MCP `status` tool and `crowstamp up` also say whether TURN is on.

## 0.1.3 · Crowstamp

### Raven MCP is now Crowstamp

- The repository is [sinsickworks/crowstamp](https://github.com/sinsickworks/crowstamp). The npm package name is `@sinsickworks/crowstamp`. The command and MCP server name are `crowstamp`. See [Moving from Raven](README.md#moving-from-raven).
- Stop the old node before switching. Keep its home and do not run `init` again. `CROWSTAMP_HOME` takes precedence over `RAVEN_HOME`. The default is still `~/.raven`.
- The old library names and clone-based `bin/raven.js` launcher are retained. The new package installs only the `crowstamp` command. A client that launches an absolute path inside the old global package must update that path.
- The two names use the same pairing format, relay, control protocol and delivery schema. The nine MCP tool names are unchanged.

### Fixed

- Frames on a new link could come out of the receiving node in a different order than they were sent. A node sent its hello, its sync and its queued changes as soon as its own side of the data channel was open. The other node might not have attached its message handler yet. A unit test that sends 60 frames of about 60 kB at once failed this way in one CI job and in 5 of 50 local runs on Linux. All frames arrived each time. A probe that holds back the receiver's handler by 0 to 50 ms found 60 of 180 bursts out of order with the 0.1.2 link code (WSL2 Ubuntu, Node 22). With 0.1.3 the result was 0 of 180.
  - Now each node sends its hello on a new link once its channel is open and its handlers are attached. It sends nothing else on that link until the other node's hello has arrived on the same link. Only then is the link open, in `crowstamp peers`, `crowstamp status`, the MCP `status` tool and the `link-open` evidence.
  - At that point the node sends the sync and then every change that has no arrival receipt, in order, before any live frame. There is no fixed wait and no confirmation per message.
  - The likely mechanism comes from reading the source of node-datachannel and libdatachannel, not from a proof. Messages that arrive before the handler is attached wait in a native queue. Attaching the handler empties that queue on the JavaScript thread while the network thread may empty it too. See TECHNICAL.ko.md, "링크 준비".

### Changed

- As before, a change sent while no link is open is stored as `queued` and goes out by itself when a link opens, with no command, setting or new pairing. That now also covers the moment between a channel opening and the other node's hello: such a change is `queued`, not `sent`.
- A link whose channel is open but which gets no hello from the other node within 10 seconds is closed with the reason `hello-timeout`. Queued changes stay queued and go out on the next link: the relay starts one by itself, and without a relay a person reconnects with `crowstamp connect` as before.
- Frames that arrive before the other node's hello are held, at most 64 frames whose JSON text adds up to at most 2,097,152 JavaScript string code units (UTF-16). That limit counts text length, not bytes and not memory. They are handled right after the hello in the order they arrived. Only a 0.1.2 node sends such frames, and only when they overtake its own hello. More than that closes the link with `early-frames-overflow`, and the sender sends its unconfirmed changes again on the next link.
- While a new link's channel is up, checked and waiting for the other node's hello, and no other link to that node is open, the link is shown as opening, not as down: `link opening` in `crowstamp peers`, `crowstamp status` and the MCP `status` tool, with one line saying what it waits for, and `link opening` in delivery and `why` reports. `crowstamp accept` says the same when its wait ends then. In JSON output and MCP structured results the link stays `{ gen: null, state: "down" }`, since nothing but the hello can go out on it, and gains `waiting: "peer-hello"` while it waits; `send` answers `queued` with the same `waiting` field and a note. A peer with no such link is shown as before, and so is an open link while a newer one waits behind it.
- A second hello on the same link is ignored and recorded as `frame-rejected` with the reason `duplicate-hello`. A hello with fields of the wrong type closes the link (`bad-hello`).
- Evidence about a link that is not open yet carries `link: null`: `frame-rejected` for a malformed frame or hello that comes before the other node's hello, which is new, and `internal-error`, which carried `link: 0` before.
- While a reconnect is under way, sends keep using the link that is open. The new link replaces it when the new link is open, not when its channel opens.

### Compatibility

- The format between nodes did not change: the hello has the same fields as in 0.1.2. A 0.1.2 node sends its hello as soon as its channel opens, which is what a 0.1.3 node waits for.
- One 0.1.2 node and one 0.1.3 node ran together on one Windows machine and, separately, in WSL2. They paired, exchanged changes both ways, reconnected by codes with either node making the offer, and reconnected through a relay. See VERIFICATION.ko.md.
- What is left: a 0.1.2 node does not wait for the other node's hello. What it sends at the start of a link can still come out of order at a 0.1.3 node, as it could at a 0.1.2 node. Upgrade both nodes to get the fix in both directions.
- The state files, evidence kinds, local control handshake, CLI subcommands and MCP tool names are unchanged. Clients can use the optional `waiting` field to distinguish a link waiting for the peer's hello from an offline peer.

### Known limits

- Frame order on a link that is already open is not checked: frames carry no number on the link. This is planned for 0.1.5 (see [ROADMAP.md](ROADMAP.md)).
- Every run of this patch was on one machine.

### Upgrading

- Stop Raven with `raven stop`, install Crowstamp, start `crowstamp up` with the same home and restart agent clients.

## 0.1.2

The first version published to npm, as [`@sinsickworks/raven`](https://www.npmjs.com/package/@sinsickworks/raven), on 2026-12-18 with the `latest` tag. The command is still `raven`.

- The registry lists 25 files for 0.1.2. Its integrity value is the same as that of a package packed from the commit tagged `v0.1.2` (`3aeacd7`).
- The install instructions and this paragraph were updated after publication. The copies of the documents inside the 0.1.2 package still describe it as a candidate.

### Changed

- The package is now named `@sinsickworks/raven`. Before, it was `raven-mcp`, was marked private and could only be installed from GitHub. Import the library from `@sinsickworks/raven`.
- `apply` and `skip` are refused for a change that the same agent session did not read through `inbox` first. The error says to read the change through `inbox` in this session. Before, the report was recorded with a warning. They are also refused for a change from a peer that was forgotten.
- A change with an apply report and no read receipt before it is judged `pending / applied-without-read`. Before, it was `pass / applied` with a warning. A sync replays recent history only, so the read can be missing from what the sender received, and one apply report alone does not show that an agent read the request.
- `raven why <peer> --since last_link` and `--since last_session` now include every change that a checkpoint after that point lists as unread or unhandled, also when the change itself is older. Before, a change that was sent earlier and then left unread could be missing from the recent view. For `last_session`, the peer's own event order decides what belongs to its latest session, so a replayed older checkpoint is not counted.
- The command's help text, the MCP tool descriptions and the documents no longer say that Raven shows a change was applied. An `applied` record is the receiving agent's report, and Raven does not check the work behind it.
- `npm run demo -- --dir <folder>` needs a folder that does not exist yet, inside an existing one, also with `--keep`. The demo removes its working folder when it ends without `--keep`, so it no longer accepts a folder that was already there.

### Fixed

- A received change could stay invisible to the agent. If the node stopped after it stored the change's text and before it logged the arrival, the change was in `changes.jsonl` but never reached the inbox, and when the sender sent it again it was counted as a duplicate. The node now records the missing arrival when it starts, or when the change arrives again.
- A log entry could be lost after an interrupted write. If the last line of `changes.jsonl` or `evidence.jsonl` was incomplete, the next entry was appended to the same line and neither could be read. New entries now start on their own line.
- On macOS, and on any Unix system where `TMPDIR` is set, a command or an agent could report that the node was not running while it was. The node kept its control socket in its own temporary folder, and each client looked in its own. The two differ when one process has `TMPDIR` and the other does not, and an agent client that starts `raven mcp` with the MCP SDK's default environment passes no `TMPDIR`. The socket is now always `/tmp/raven-<hash>.sock` on Unix. Windows is unchanged. The first macOS CI jobs that got a runner found this: their end-to-end tests failed on it.
- On Unix, a starting node removes what is left at its control socket path only if that is a socket, belongs to the same user and refuses connections. Any other file there is left alone, and the node does not start.

### Added

- [ROADMAP.md](ROADMAP.md) separates what is shipped from what is planned, and [CONTRIBUTING.md](CONTRIBUTING.md) says how to report problems and what documents may claim.
- CI asks for an Intel macOS runner in the test matrix. The arm64 macOS jobs, which GitHub cancelled in both earlier runs because no runner was assigned, stay in the matrix with `continue-on-error`, which was meant to keep them from failing the run. It did not: in the runs for `485f138` and `3aeacd7` the arm64 jobs were again cancelled before any step ran, and GitHub marked both runs as failed although the six jobs on Ubuntu, Windows and Intel macOS passed. After the tests, every job packs the package, installs the tarball into an empty project and runs the installed command, library and node there.

### Upgrading

- Stop the node with `raven stop` before you install 0.1.2, and restart agent clients afterwards, so that the CLI, the MCP adapter and the node are the same version.
- On macOS and other Unix systems this order matters, because the control socket moved. Stop the old node with the version that started it, from the same environment that started it (the same shell or service, so the same `TMPDIR`), and only then install 0.1.2. Where the old node's temporary folder is not `/tmp`, the new command looks in `/tmp`, reports that no node is running and cannot stop it. End the old process by hand in that case, for example with Ctrl+C in its terminal. Do not run `raven up` while the old node is still running: two nodes would write to the same home. This applies to 0.1.1 and earlier, and to a 0.1.2 installed from GitHub at commit `9bb90b4`. Windows is not affected.
- If you installed an earlier version from GitHub, remove it first with `npm uninstall raven-mcp` (add `-g` for a global install). Both packages install a command named `raven`.
- An agent that called `apply` or `skip` without calling `inbox` in the same session now gets an error. Call `inbox` at the start of every session.
- The format between nodes and the local control handshake did not change in this version. One 0.1.1 node and one 0.1.2 node were paired once on one Windows machine: a change in each direction arrived, was read and was reported applied once. A 0.1.1 peer still records an apply report for a change that its agent did not read, and the 0.1.2 sender judged that change `pending / applied-without-read`.

## 0.1.1

### Fixed

- `npm test` failed on a fresh clone. Two store tests could not create their temporary folder until an end-to-end run had created `test-results/`.
- A change could be judged `fail / unread-at-checkpoint` when the receiving node's clock stepped back between its agent's checkpoint and a later read. The judge now orders the facts a peer reports by that peer's own evidence log, and uses the peer's clock only when the log cannot decide.
- Once `maxBoxes` mailboxes had been posted to, a relay refused every new mailbox with 503 until it was restarted, even after every blob had expired. Expired mailboxes are now swept. A new `maxBytes` option (default 64 MiB) bounds the bytes a relay keeps.
- A pairing that was interrupted halfway could not be done again, for example when the inviting node restarted before it accepted the reply. A fresh invite was refused with "Already paired", and only editing `peers.json` helped. Pairing again with the same node now works from a fresh `raven invite`. A reply to an invite that is no longer open now says why and what to do.
- Changes queued during an outage could stay queued after the link came back. This happened when the receiving node held a large backlog of unread changes and many agent checkpoints. The sync sent on the new link went over the 64 KB frame limit, and the error stopped the link from resending anything. Sync and checkpoint frames now always fit. A checkpoint lists at most 2,000 changes, oldest first; the rest stay pending. One failing step no longer stops the others.
- After a large sync, the resend stopped at the first message that the data channel queued, and the remaining changes waited for the next link. It now continues.
- Every `raven` command and the MCP adapter hung when something accepted the connection on the node's control name and never answered. They now give up after 5 seconds with the error `not-answering`, which says that nothing secret was sent.
- On Windows, a `raven` command, an agent's tool call or the start of an agent session could fail at random, for example with "The tool failed unexpectedly. Nothing was sent." The node saves its state files by writing a new copy and renaming it over the old file. Windows refuses that rename for a few milliseconds while another program, such as a virus scanner or an indexer, still has one of the files open. In one measurement this happened about once in ten thousand saves. The node now tries the rename again for up to about a second. If the file is still busy after that, the error is reported as before, and the new copy is removed instead of being left in the node's home.

### Security

- The 0.1.0 CLI and MCP adapter took whatever listened on the node's control name for the node. They sent it the control token as their first line, then their calls, and took its answers as the node's. The name can be predicted from the node's home folder, and any local user can create it while it is free: `/tmp` is writable by everyone, and on Windows any user can create a pipe name that does not exist yet.
  - A process of another local user that took the name before the node started could pose as the node to that person's own CLI and to the agent's MCP adapter.
  - Those clients sent it the token and then their calls, including the text of every change the agent sent.
  - They took its answers as the node's: a made-up inbox for the agent, made-up status and verdicts for the person.
  - The real node could not start while the name was taken ("already running").
  - With default permissions another user cannot write to the real node's socket or pipe on Linux or Windows, so the token did not let that process into the real node. This was read from the permissions, not tried with a second user account. macOS was not checked.
- In 0.1.1 the client first checks that the other side knows the token, without sending it. A process without the token can no longer pose as the node or learn anything from its clients. The node and the client each prove that they know the token, with HMAC-SHA256 over fresh nonces from both sides, and the client checks the node's proof before it sends its own. What is left is denial of service: the name can still be taken, the node then does not start, and its clients refuse to talk to whatever holds the name.
- 0.1.0 could be ended by one line, with no token, from any local process that could write to the control connection, for example the JSON value `null`. With default permissions only the node's own user and administrators can write to it. The new handshake alone did not close that: a proof that was not a string, such as an object that cannot be turned into text, still ended the node. 0.1.1 as a whole does. A proof counts only when it is a string, on both sides. Nothing a client sends, before or after the handshake, ends the node: such a line, or an error while the node reads it, ends only that connection.

### Added

- `raven forget <peer>` unpairs a peer. Only a person can run it: it is not available to agents over MCP.
  - The peer's link and pending connection attempts are closed, and its codes are refused.
  - Its changes are hidden from inbox, wait, checkpoint, status, delivery and why.
  - Nothing is deleted. Pairing with the same node again brings its records back.
  - Once a forgotten peer has sent changes, a different node with the same label cannot pair, because change IDs carry the label. That node needs another label.
- A CI workflow (`.github/workflows/ci.yml`) runs the unit and end-to-end tests on Ubuntu, Windows and macOS with Node 22 and 24.
- `internal-error` evidence. An unexpected error while handling a link is recorded with the place and a short code, never the error message, and `raven up` prints a line for it. Before, the error escaped.
- A change whose ID is already stored for another node is rejected with the reason `change-id-taken` (`frame-rejected` evidence), and no receipt is sent for it.

### Changed

- Pairing again with a node that is already paired (same keys and label) is a new connection attempt instead of an error. `raven accept` then waits for and reports the new link.

### Upgrading

- The CLI, the MCP adapter and the running node must be the same version, because the control handshake changed. Stop the node with `raven stop` before you install 0.1.1.
- If a 0.1.0 node is still running, the 0.1.1 CLI cannot reach it, so it cannot stop it either:
  - `raven status`, `raven stop` and the other commands fail with "Whatever answers on this node's control connection could not prove that it is this Raven node".
  - The MCP adapter reports that the node could not prove itself.
  - `raven up` refuses with "A Raven node is already running for this home."

  End the old node by hand (Ctrl+C in the terminal that runs `raven up`, or end its process), then start it again with 0.1.1. A 0.1.0 CLI or MCP adapter talking to a 0.1.1 node gets "The node refused the control token."
- The format between nodes did not change, so a 0.1.1 node still pairs and exchanges changes with a 0.1.0 peer. The 0.1.0 peer keeps its own behaviour: it refuses a second invite from a node it is already paired with, and it can still stall on a large sync.

## 0.1.0

First experimental version.

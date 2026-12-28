# Crowstamp roadmap

This file separates what Crowstamp does today from what is only planned. Everything under "Planned" is unbuilt unless it says otherwise. The order is the intended order of work, not a schedule, and no item has a date. A version number names the release an item is meant for, not a date.

Last updated for 0.3.0.

## What stays the same

These hold for every item below.

- **Crowstamp stands alone.** The core is a node, a CLI for people and an MCP server for agents. It needs no account and no service run by anyone else.
- **People pair, by hand.** Two people exchange codes and compare a safety number. Agents can only reach peers that a person paired.
- **Servers are optional and self-hosted.** A relay only helps two paired nodes reconnect. It never carries changes and cannot read what it stores.
- **Trust and addresses are separate.** Keys pinned at pairing decide who a peer is. Network addresses only say where to reach it, and learning an address never grants trust.

## Shipped in 0.1.x

- Node, CLI and stdio MCP server (`crowstamp up`, `crowstamp mcp`, nine MCP tools).
- Manual pairing with two codes, a safety number, and `crowstamp forget` to unpair.
- A direct WebRTC data channel between two nodes, with STUN servers and, if a person turns it on, TURN.
- Reconnection by codes (`crowstamp connect`), or automatically through an optional self-hosted relay (`crowstamp relay`).
- Receipts for arrived, read, returned to unread, applied and skipped, replayed after a reconnect and deduplicated. Unconfirmed changes are sent again.
- Verdicts (pass, fail, pending) with causes taken from the other node's own records.
- Automated tests on one machine, one recorded exchange between two LLM agent clients on one machine, and two runs between two physical machines with Claude Code on both. See the [README](README.md#status) and [VERIFICATION.ko.md](VERIFICATION.ko.md).

See [current limits](README.md#current-limits). `applied` is the receiving agent's own report, and Crowstamp does not check the work behind it. With 0.3.0, you can count commits in an observation that a person brings.

## Changes in 0.1.3

- A node sends nothing on a new link but its hello until the other node's hello has arrived on that link. Changes sent meanwhile are stored as queued and go out by themselves once the link is open, after the sync. While it waits, the link is shown as opening rather than down. A link that gets no hello within 10 seconds is closed, and the next link, made by the relay or by `crowstamp connect`, takes over. This removes the trigger of the frame order problem seen in 0.1.2 tests. See the [changelog](CHANGELOG.md) for what it does and does not cover.

## Changes in 0.1.4

- A reply or answer code that a person pastes late connects for as long as the code is valid. Up to 0.1.3 it stopped working after about 30 seconds.
- STUN is on by default for new nodes, with public servers. `--no-stun` turns it off.
- TURN as an option: `--turn bu-ble`, off by default. bu-ble hands the node short-lived credentials, and encrypted packets go through the TURN server when there is no direct path. A person has to choose it, because changes otherwise never pass through a server.

See the [changelog](CHANGELOG.md).

## Changes in 0.1.5

- Run the same two-node demonstration through `crowstamp demo` or `npm run demo`. The packaged CLI includes the MCP client it needs.
- Each direction of a link between two 0.1.5 nodes numbers frames independently. Reordering is limited to 64 positions, 2 MiB of buffered JSON and five seconds. A cumulative acknowledgement also catches a stalled final frame. Older peers use their original wire format.
- On failure the link closes, records a reason and uses the existing resync and resend on reconnect. The node detecting the fault limits relay recovery to three attempts. A manual connection or a stable link resets that budget. See the [technical notes](TECHNICAL.ko.md) for exact behavior.
- Tests inject out-of-order, duplicate, delayed and missing frames. They cover both recovery and the retry limit.

## Changes in 0.2.0

- [`crowstamp doctor`](README.md#check-a-connection) checks the local control connection, compares versions, probes the running node's configured relay and shows per-peer history and upcoming retries. Human and JSON reports omit addresses and secrets.
- Automatic recovery through a relay now waits longer after each failed attempt, up to one minute. The node logs failures before the first hello, retry times and outcomes. Manual recovery still works without a relay.
- Local tests cover a relay outage, a failed link, a lost HTTP response after successful signaling and queued delivery after recovery. The real-network tests below remain open.

## Changes in 0.3.0

- [`crowstamp result`](README.md#check-a-result) checks one operation that should be committed once. A person lists the changes that asked for it and brings an observation of the receiver's store. Delivery verdicts, the wire format and the nine MCP tools stay as they are.
- The observation is a small neutral JSON file. Crowstamp does not connect to a store, and readers for particular stores stay outside the core. One for SQLite ships as an example.
- Tests cover a rolled-back transaction, a worker killed between its commit and its report, a resend that commits again, both with and without a guard, and windows that do not cover the attempts. They run on one machine with synthetic data.

## Planned

### 1. More tests between real machines

Two runs on 2026-12-24 connected a Windows PC and a Linux machine: one on the same home network, and one from a phone hotspot to home internet with a STUN server. Each was done once, and both NATs in the second run allow direct connections. Next is to cover the harder cases and write down what happens, including what fails:

- stricter NAT types, such as symmetric NATs and company networks, with STUN only and with TURN, to learn where each is enough;
- slow or lossy networks, and a network that changes while a link is open;
- a relay on a real host behind TLS;
- a real Mac, including Apple silicon: the macOS evidence so far is CI on Intel and arm64 runners (Node 22 and 24, commit `4a076f2`), with nothing by hand;
- LLM agent clients on both machines, for longer than one short exchange.

Results go into the verification record with dates, versions and the cases that did not work.

### 2. Setup and running as a service

Ideas, with names that may change:

- `crowstamp setup`: one guided path through creating a node, starting it and pairing, in place of five separate commands.
- Service mode: registering the node with the operating system so that it starts at login and restarts after a crash. Today the node runs in a terminal.

### 3. Result evidence and recovery

- **Result references.** Let an `apply` report carry a reference that the sender can check for itself, such as a commit ID, a file digest or a test run ID. Crowstamp would carry and display the reference. Checking it would still be up to the sender, and Crowstamp would still not inspect the receiver's work.
- **A window that does not depend on clocks.** `crowstamp result` compares times from two or three machines. The node could hand out a one-time value once every attempt has reported. An observation that carries it was made after those reports, whatever the clocks say.
- **More than one store or receiver** for one operation. Today each needs its own check.
- **Recovery.** Clear, tested steps for the bad days: a node's home is lost or damaged, a log has a broken entry, a machine is replaced, or a peer must be paired again without losing its history. This includes compacting the evidence log, which today only grows.

### 4. Optional private discovery through bu-ble

Planned, not started. The only use of bu-ble so far is the optional TURN credentials (`--turn bu-ble`). They do not help two nodes find each other.

Today people carry connection details between nodes by hand, as codes, unless both nodes use a relay. bu-ble could carry those details for them. It would be two separate steps, and a node could use either one without the other:

1. **A private invitation link for the first connection.** In place of pasting a long invite code and a reply code, one person sends a private link that expires, and it brings the two nodes together once. The people still check who they paired with: they compare the safety number themselves, as they do today.
2. **Reconnection.** Two nodes that are already paired find each other's current connection details again after an address changes or a node restarts. This is the job that a self-hosted relay does today.

The conditions for building either step:

- **Optional.** Crowstamp keeps working with manual codes and a self-hosted relay. No account becomes mandatory.
- **Private and expiring.** A link or an entry is visible only to the people or peers it is meant for and disappears after a short time. There are no public Pops: nothing about a node is listed in the open.
- **Addresses only.** Discovery may tell a node where a peer is. It never decides who a peer is. Identity is checked by people, through pinned keys and the safety number, and nothing that discovery delivers can pair a node on its own or replace a peer's keys.

### 5. Multi-peer delivery

A node can already pair with several peers, but each change goes to exactly one of them. Later work: one change addressed to several peers, with a verdict per receiver and a combined view.

### 6. Protocol maturation

- A versioned wire protocol and a written compatibility policy between versions.
- Incremental sync in place of replaying recent history each time a link opens.
- Key rotation.
- TURN over TCP or TLS, for networks that block UDP: the WebRTC library in use does TURN over UDP only. Also a setting for a person's own TURN server.
- Rate limiting for the relay.

## Not planned

- A hosted service that every user must sign up for.
- A server that can read changes.
- Crowstamp judging whether an agent's work is correct.

# Crowstamp delivery replay

[SINSICK LABS (신식자동업)](https://labs.sinsickworks.com/opensource/) develops Crowstamp and publishes these experiments.

[Reproduce one completion report and two database writes](recovery.md) · [한국어](recovery.ko.md)

[Compare all three stop points](https://sinsickworks.github.io/crowstamp/recovery.html#retry) · [한국어로 비교하기](https://sinsickworks.github.io/crowstamp/recovery.ko.html#retry)

[Open the replay](https://sinsickworks.github.io/crowstamp/) · [한국어](https://sinsickworks.github.io/crowstamp/?lang=ko) · [Crowstamp source](https://github.com/sinsickworks/crowstamp/tree/main)

Crowstamp used to be called Raven MCP. The historical experiments keep their pinned source commits and recorded outputs. The CLI label and links use the current name.

This branch serves a browser replay of a [Crowstamp 0.1.5 demo](https://github.com/sinsickworks/crowstamp/blob/v0.1.5/src/demo.js). The browser computes the verdict for each step. It doesn't start a node, open a network connection to another user, or call a language model.

To run both cases on your machine, use Node.js 22 or later and npm.

```sh
npx @sinsickworks/crowstamp@0.1.5 demo
```

The second session deliberately skips its inbox. At the end, expect `PASS · 0 fail · 3 pass · 0 pending`. See the [package verification record](https://github.com/sinsickworks/crowstamp/blob/main/VERIFICATION.ko.md) (Korean).

## Replay data

- [`v0.1.5/trace.json`](v0.1.5/trace.json) holds selected sender-side records from one run of the published npm package on 2026-12-28 on Windows, using Node 24.22.2. The run used two node processes, scripted MCP clients, a local signaling relay and real WebRTC data channels. The labels seoul and busan are examples on one machine.
- The message bodies and node IDs are omitted. The peer is identified by its demo label. Times are relative to the first journal entry, with a 1 ms offset to preserve positive timestamps. Gaps in the event numbering reflect omitted events.
- [`v0.1.5/judge.js`](v0.1.5/judge.js) and [`v0.1.5/format.js`](v0.1.5/format.js) come from [the same release](https://github.com/sinsickworks/crowstamp/tree/v0.1.5/src). The UI passes an increasing prefix of the journal to the judge and displays a single delivery with the CLI formatter.
- Case 1 starts at an unread checkpoint. Choose **Start over** to step from the first send. Case 2 simulates a dropped arrival receipt. Each of the three `link-open` records has `ordered: true`. The separate [recovery test](https://github.com/sinsickworks/crowstamp/blob/v0.1.5/test/unit/recovery.test.js) injects reordered, duplicate and missing frames.
- An apply receipt records the receiving agent’s report. The demo does not verify changes to a codebase.

## Earlier recordings

- The video and field notes retain their original runs. The root-level `trace.json`, `judge.js` and `format.js` correspond to [a0b5f08](https://github.com/sinsickworks/crowstamp/tree/a0b5f08cccddce2c076855aa43c87d459a989f97/src). The checkpoint comparison uses that trace and judge.
- The [field note](https://sinsickworks.github.io/crowstamp/handoff.html) ([한국어](https://sinsickworks.github.io/crowstamp/handoff.ko.html)) lets you remove a single checkpoint and compare the verdicts. To run the small `compare.mjs` example, save it in a checkout of the main project, alongside `src/` and `test/`.
- [Codex app server](https://sinsickworks.github.io/crowstamp/codex.html) compares an HTTP result and a reported outcome. [Windows and WSL2](https://sinsickworks.github.io/crowstamp/wsl.html) traces a task returned to the inbox after a session ends. Both pages include runnable scripts and recorded output from one PC.

To serve this branch locally, run `python -m http.server 8000 --bind 127.0.0.1` and open http://127.0.0.1:8000/. The demo in the [main branch](https://github.com/sinsickworks/crowstamp/tree/main#demo) runs the actual processes.

Project source is under [MIT](LICENSE). The included webfonts have their own terms for [Space Grotesk](space-LICENSE.txt), [Inter](inter-LICENSE.txt), [IBM Plex Mono](plex-LICENSE.txt) and [Sinsick Works](sinsick-font-LICENSE.txt).

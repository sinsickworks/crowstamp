// Questions to a person in a terminal. Closing the input (Ctrl+C, Ctrl+D or
// the end of the stream) ends setup instead of leaving a question open.

import { createInterface } from 'node:readline';

export class Cancelled extends Error {
  constructor() {
    super('Setup was stopped.');
    this.code = 'cancelled';
  }
}

export function createPrompter({ input = process.stdin, output = process.stdout } = {}) {
  // Answers may be pairing codes: keep no history of them.
  const reader = createInterface({ input, output, historySize: 0 });
  let closed = false;
  let cancel;
  const cancelled = new Promise((resolve, reject) => { cancel = () => reject(new Cancelled()); });
  // Whoever is asking or waiting sees the rejection; nobody may be.
  cancelled.catch(() => {});
  reader.once('close', () => {
    closed = true;
    cancel();
  });
  return {
    /** Rejects when the person stops setup, also while nothing is being asked. */
    cancelled,
    ask(prompt) {
      if (closed) return Promise.reject(new Cancelled());
      return Promise.race([cancelled, new Promise(resolve => reader.question(prompt, answer => resolve(answer.trim())))]);
    },
    write(line = '') {
      output.write(`${line}\n`);
    },
    close() {
      reader.close();
    }
  };
}

// Development experiment, outside the npm package. Each check lives for one
// round trip to a trusted reader. No ticket is stored or added to the wire,
// the observation schema or the result returned to the caller.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertNoLeaks } from '../src/privacy.js';
import { LABEL } from '../src/protocol.js';
import { judgeResult, ObservationError, parseObservation, RESULT_KEY } from '../src/result.js';

const pending = reason => ({ status: 'pending', verdict: 'not-established', reasons: [reason] });
const targets = facts => facts.attempts.map(({ id, to }) => [id, to]);

/**
 * facts() asks the sender for its current, explicitly listed attempts.
 * read({ ticket, operation, receiver, source, revision }) must open a NEW
 * snapshot after receiving the request and return { ticket, observation },
 * where observation is the original observation/1 text or bytes. Echoing
 * the current ticket on cached data would defeat this experiment.
 *
 * A null ticket allows a check for duplicates while attempts are open.
 * It can never establish zero or one commit. Keep every other 0.3.0 check.
 */
export async function checkAfterReports({ operation, source, revision = null, facts, read }) {
  if (typeof operation !== 'string' || !RESULT_KEY.test(operation) ||
      typeof source !== 'string' || !LABEL.test(source) ||
      (revision !== null && (typeof revision !== 'string' || !RESULT_KEY.test(revision)))) {
    throw new ObservationError('Invalid operation, source or revision.');
  }
  const scope = assertNoLeaks({ operation, source, revision });
  const before = structuredClone(await facts());
  const plan = judgeResult({ ...before, ...scope });
  const settled = before.attempts.every(attempt => Number.isFinite(attempt.settledAt));
  const ticket = settled ? randomUUID() : null;
  const reply = await read({ ...scope, receiver: plan.receiver, ticket });
  if (!reply || reply.ticket !== ticket) return pending('observation-request-mismatch');
  if (typeof reply.observation !== 'string' && !(reply.observation instanceof Uint8Array)) {
    throw new ObservationError('The reader must return observation text or bytes.');
  }
  const observation = parseObservation(reply.observation);
  const after = await facts();
  if (before.node !== after.node || !isDeepStrictEqual(targets(before), targets(after))) {
    return pending('attempts-changed');
  }
  const result = assertNoLeaks(judgeResult({ ...after, ...scope, observation }));
  // A receipt arriving during the read can change the delivery verdict.
  // It cannot undo two observed commits, or close an earlier snapshot.
  if (result.verdict !== 'committed-more-than-once') {
    if (!settled) return pending('attempt-open');
    if (!isDeepStrictEqual(before.attempts, after.attempts)) return pending('attempts-changed');
  }
  return { status: result.status, verdict: result.verdict, reasons: result.unresolved.map(item => item.code) };
}

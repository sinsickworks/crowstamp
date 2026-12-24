// A self-signed certificate for one WebRTC link, kept in memory only. The
// WebRTC library makes one by itself but never hands it out, and a link that
// has to start over needs the same one again: its fingerprint is already in
// the code the other person holds.

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const DAY = 24 * 60 * 60 * 1000;

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const size = [];
  for (let n = body.length; n > 0; n >>>= 8) size.unshift(n & 0xff);
  return Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 0x80 | size.length, ...size]), body]);
};
const seq = (...parts) => der(0x30, ...parts);
const utcTime = ms => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const ECDSA_SHA256 = seq(der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
const NAME = seq(der(0x31, seq(der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from('crowstamp')))));

/** An ECDSA P-256 certificate and its key, both PEM. */
export function selfSigned(now = Date.now()) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40;
  const body = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_SHA256,
    NAME,
    seq(utcTime(now - DAY), utcTime(now + 30 * DAY)),
    NAME,
    publicKey.export({ type: 'spki', format: 'der' })
  );
  const cert = seq(body, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

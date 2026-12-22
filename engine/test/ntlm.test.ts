import assert from 'node:assert/strict';
import { createHmac, X509Certificate } from 'node:crypto';
import { test } from 'node:test';
import {
  Av, channelBindingHash, endPointBinding, lmv2Response, md4, ntlmv2Response, ntowfv2, parseAvPairs, parseLogin, parseType2, type1Message, type3Message,
} from '../src/providers/ntlm.ts';
import { TLS_CERT } from './ews-mock.ts';

const hex = (s: string) => Buffer.from(s.replace(/\s/g, ''), 'hex');

test('MD4 matches RFC 1320', () => {
  const vectors: [string, string][] = [
    ['', '31d6cfe0d16ae931b73c59d7e0c089c0'],
    ['a', 'bde52cb31de33e46245e05fbdbd6fb24'],
    ['abc', 'a448017aaf21d8525fc10ae87aa6729d'],
    ['message digest', 'd9130a8164549fe818874806e1c7014b'],
    ['abcdefghijklmnopqrstuvwxyz', 'd79e1c308aa5bbcdeea8ed63df412da9'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '043f8582f241db351ce627e153e7f0e4'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', 'e33b4ddc9c38f2199c3e7b164fcc0536'],
  ];
  for (const [input, digest] of vectors) assert.equal(md4(Buffer.from(input)).toString('hex'), digest);
});

// MS-NLMP 4.2.1 and 4.2.4
const credentials = { username: 'User', password: 'Password', domain: 'Domain' };
const serverChallenge = hex('0123456789abcdef');
const clientChallenge = hex('aaaaaaaaaaaaaaaa');
const targetInfo = hex('02000c0044006f006d00610069006e00 01000c00530065007200760065007200 00000000');

test('NTLMv2 matches MS-NLMP 4.2.4', () => {
  const key = ntowfv2(credentials);
  assert.equal(key.toString('hex'), '0c868a403bfd7a93a3001ef22ef02e3f');
  assert.equal(lmv2Response(key, serverChallenge, clientChallenge).toString('hex'), '86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  const { response, sessionBaseKey } = ntlmv2Response(key, serverChallenge, clientChallenge, Buffer.alloc(8), targetInfo);
  assert.equal(response.subarray(0, 16).toString('hex'), '68cd0ab851e51c96aabc927bebef6a1c');
  assert.equal(sessionBaseKey.toString('hex'), '8de40ccadbc14a82f15cb0ad0de95ca3');
});

test('channel bindings', () => {
  // Published by Microsoft in "NTLM and Channel Binding Hash (aka Extended Protection for Authentication)".
  assert.equal(endPointBinding(hex('E3CA49271E5089CC48CE82109F1324F41DBEDDC29A777410C738F7868C4FF405')).toString('hex'), '6ea19df066da4622051f9c4f92c6df74');
  assert.equal(channelBindingHash(new X509Certificate(TLS_CERT).raw).length, 16);
});

function challenge(info: Buffer) {
  const b = Buffer.alloc(56);
  b.write('NTLMSSP\0', 'latin1');
  b.writeUInt32LE(2, 8);
  b.writeUInt32LE(0xe28a8215, 20);
  serverChallenge.copy(b, 24);
  b.writeUInt16LE(info.length, 40);
  b.writeUInt16LE(info.length, 42);
  b.writeUInt32LE(56, 44);
  return parseType2(Buffer.concat([b, info]));
}
const part = (m: Buffer, at: number) => m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at));

test('type3 with a server timestamp: MIC, zero LMv2, extra AV pairs', () => {
  const type1 = type1Message();
  const time = hex('0090d336b734c301');
  const type2 = challenge(Buffer.concat([targetInfo.subarray(0, -4), hex('07000800'), time, Buffer.alloc(4)]));
  const binding = Buffer.alloc(16, 7);
  const m = type3Message(type1, type2, credentials, { targetName: 'HTTP/mail.example.com', channelBinding: binding, clientChallenge });
  assert.deepEqual(part(m, 12), Buffer.alloc(24));
  assert.equal(part(m, 28).toString('utf16le'), 'Domain');
  assert.equal(part(m, 36).toString('utf16le'), 'User');
  const nt = part(m, 20);
  assert.deepEqual(nt.subarray(24, 32), time);
  const av = parseAvPairs(nt.subarray(44));
  assert.equal(av.get(Av.FLAGS)!.readUInt32LE(), 2);
  assert.deepEqual(av.get(Av.CHANNEL_BINDINGS), binding);
  assert.equal(av.get(Av.TARGET_NAME)!.toString('utf16le'), 'HTTP/mail.example.com');
  const session = createHmac('md5', ntowfv2(credentials)).update(nt.subarray(0, 16)).digest();
  const zeroed = Buffer.from(m).fill(0, 72, 88);
  assert.deepEqual(m.subarray(72, 88), createHmac('md5', session).update(Buffer.concat([type1, type2.raw, zeroed])).digest());
  // Key exchange needs RC4 and must never be negotiated.
  assert.equal(m.readUInt32LE(60) & 0x40000000, 0);
});

test('type3 without a server timestamp: LMv2 and no MIC', () => {
  const m = type3Message(type1Message(), challenge(targetInfo), credentials, { clientChallenge });
  assert.equal(part(m, 12).toString('hex'), '86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  assert.deepEqual(m.subarray(72, 88), Buffer.alloc(16));
});

test('malformed challenges are rejected', () => {
  assert.throws(() => parseType2(Buffer.from('nonsense')), /Invalid NTLM/);
  assert.throws(() => challenge(targetInfo) && parseType2(challenge(targetInfo).raw.subarray(0, 60)), /Invalid NTLM/);
});

test('login forms', () => {
  assert.deepEqual(parseLogin('CORP\\sara', 'x'), { domain: 'CORP', username: 'sara' });
  assert.deepEqual(parseLogin('sara@corp.local'), { domain: '', username: 'sara@corp.local' });
  assert.deepEqual(parseLogin('sara@corp.com', 'CORP'), { domain: 'CORP', username: 'sara' });
  assert.deepEqual(parseLogin('sara', 'CORP'), { domain: 'CORP', username: 'sara' });
});

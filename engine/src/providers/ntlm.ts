/** NTLMv2 client messages (MS-NLMP). Node's OpenSSL 3 has neither MD4 nor RC4, so MD4 is local and key exchange is not negotiated. */
import { createHash, createHmac, randomBytes } from 'node:crypto';

export interface NtlmCredentials { username: string; password: string; domain: string }
export interface NtlmChallenge { raw: Buffer; flags: number; challenge: Buffer; targetInfo: Buffer }
export interface Type3Options {
  /** SPN, e.g. HTTP/mail.example.com */
  targetName?: string;
  /** Result of channelBindingHash(); omit when the connection is not TLS */
  channelBinding?: Buffer;
  clientChallenge?: Buffer;
  now?: Date;
}

const SIGNATURE = Buffer.from('NTLMSSP\0', 'latin1');
const VERSION = Buffer.from([10, 0, 0, 0, 0, 0, 0, 15]);
const TARGET_INFO_FLAG = 0x00800000;
/** UNICODE | REQUEST_TARGET | NTLM | ALWAYS_SIGN | EXTENDED_SESSIONSECURITY | VERSION | 128 | 56 */
const CLIENT_FLAGS = (0x1 | 0x4 | 0x200 | 0x8000 | 0x80000 | 0x02000000 | 0x20000000 | 0x80000000) >>> 0;

export const Av = { EOL: 0, FLAGS: 6, TIMESTAMP: 7, TARGET_NAME: 9, CHANNEL_BINDINGS: 10 } as const;
const AV_FLAG_MIC = 0x2;
const MIC_OFFSET = 72;
const TYPE3_HEADER = 88;

const utf16 = (s: string) => Buffer.from(s, 'utf16le');
const hmacMd5 = (key: Buffer, ...parts: Buffer[]) => {
  const h = createHmac('md5', key);
  for (const p of parts) h.update(p);
  return h.digest();
};

/** RFC 1320 */
export function md4(input: Buffer): Buffer {
  const padded = Buffer.alloc((((input.length + 8) >> 6) + 1) << 6);
  input.copy(padded);
  padded[input.length] = 0x80;
  padded.writeBigUInt64LE(BigInt(input.length) * 8n, padded.length - 8);

  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  const rounds: { f: (x: number, y: number, z: number) => number; add: number; order: number[]; shifts: number[] }[] = [
    { f: (x, y, z) => (x & y) | (~x & z), add: 0, order: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], shifts: [3, 7, 11, 19] },
    { f: (x, y, z) => (x & y) | (x & z) | (y & z), add: 0x5a827999, order: [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15], shifts: [3, 5, 9, 13] },
    { f: (x, y, z) => x ^ y ^ z, add: 0x6ed9eba1, order: [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15], shifts: [3, 9, 11, 15] },
  ];
  const state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  for (let block = 0; block < padded.length; block += 64) {
    let [a, b, c, d] = state;
    for (const { f, add, order, shifts } of rounds) {
      for (let i = 0; i < 16; i++) {
        const t = rotl((a + f(b, c, d) + padded.readInt32LE(block + order[i] * 4) + add) | 0, shifts[i % 4]);
        [a, b, c, d] = [d, t, b, c];
      }
    }
    [a, b, c, d].forEach((v, i) => { state[i] = (state[i] + v) | 0; });
  }
  const out = Buffer.alloc(16);
  state.forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

/** Accepts DOMAIN\user, user@domain (sent as a UPN) or a plain user with a separate domain. */
export function parseLogin(username: string, domain = ''): { username: string; domain: string } {
  const user = username.trim();
  const slash = user.indexOf('\\');
  if (slash >= 0) return { domain: user.slice(0, slash), username: user.slice(slash + 1) };
  const dom = domain.trim();
  // An explicit domain means a classic DOMAIN\user logon, where the user part is the bare account name.
  if (dom && user.includes('@')) return { domain: dom, username: user.slice(0, user.indexOf('@')) };
  return { domain: dom, username: user };
}

export function ntowfv2(c: NtlmCredentials): Buffer {
  return hmacMd5(md4(utf16(c.password)), utf16(c.username.toUpperCase() + c.domain));
}

export function lmv2Response(key: Buffer, serverChallenge: Buffer, clientChallenge: Buffer): Buffer {
  return Buffer.concat([hmacMd5(key, serverChallenge, clientChallenge), clientChallenge]);
}

export function ntlmv2Response(key: Buffer, serverChallenge: Buffer, clientChallenge: Buffer, timestamp: Buffer, targetInfo: Buffer) {
  const temp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), timestamp, clientChallenge, Buffer.alloc(4), targetInfo, Buffer.alloc(4)]);
  const proof = hmacMd5(key, serverChallenge, temp);
  return { response: Buffer.concat([proof, temp]), sessionBaseKey: hmacMd5(key, proof) };
}

export function parseAvPairs(b: Buffer): Map<number, Buffer> {
  const pairs = new Map<number, Buffer>();
  for (let at = 0; at + 4 <= b.length;) {
    const id = b.readUInt16LE(at);
    const len = b.readUInt16LE(at + 2);
    if (id === Av.EOL) break;
    pairs.set(id, b.subarray(at + 4, at + 4 + len));
    at += 4 + len;
  }
  return pairs;
}

function encodeAvPairs(pairs: Map<number, Buffer>): Buffer {
  const parts: Buffer[] = [];
  for (const [id, value] of [...pairs, [Av.EOL, Buffer.alloc(0)] as const]) {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(id, 0);
    head.writeUInt16LE(value.length, 2);
    parts.push(head, value);
  }
  return Buffer.concat(parts);
}

function fileTime(d: Date): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE((BigInt(d.getTime()) + 11_644_473_600_000n) * 10_000n);
  return b;
}

export function type1Message(): Buffer {
  const b = Buffer.alloc(40);
  SIGNATURE.copy(b);
  b.writeUInt32LE(1, 8);
  b.writeUInt32LE(CLIENT_FLAGS, 12);
  // Empty domain and workstation fields still carry a valid payload offset.
  b.writeUInt32LE(40, 20);
  b.writeUInt32LE(40, 28);
  VERSION.copy(b, 32);
  return b;
}

export function parseType2(raw: Buffer): NtlmChallenge {
  if (raw.length < 32 || !raw.subarray(0, 8).equals(SIGNATURE) || raw.readUInt32LE(8) !== 2) throw new Error('Invalid NTLM challenge');
  let targetInfo: Buffer = Buffer.alloc(0);
  if (raw.length >= 48) {
    const len = raw.readUInt16LE(40);
    const at = raw.readUInt32LE(44);
    if (at + len > raw.length) throw new Error('Invalid NTLM challenge');
    targetInfo = raw.subarray(at, at + len);
  }
  return { raw, flags: raw.readUInt32LE(20), challenge: raw.subarray(24, 32), targetInfo };
}

export function type3Message(type1: Buffer, type2: NtlmChallenge, credentials: NtlmCredentials, o: Type3Options = {}): Buffer {
  const clientChallenge = o.clientChallenge ?? randomBytes(8);
  const av = parseAvPairs(type2.targetInfo);
  const serverTime = av.get(Av.TIMESTAMP);
  if (serverTime) {
    const flags = Buffer.alloc(4);
    flags.writeUInt32LE(((av.get(Av.FLAGS)?.readUInt32LE(0) ?? 0) | AV_FLAG_MIC) >>> 0);
    av.set(Av.FLAGS, flags);
  }
  // All-zero bindings mean "none", as Windows clients send without TLS.
  av.set(Av.CHANNEL_BINDINGS, o.channelBinding ?? Buffer.alloc(16));
  av.set(Av.TARGET_NAME, utf16(o.targetName ?? ''));

  const key = ntowfv2(credentials);
  const { response, sessionBaseKey } = ntlmv2Response(key, type2.challenge, clientChallenge, serverTime ?? fileTime(o.now ?? new Date()), encodeAvPairs(av));
  // With a server timestamp the LMv2 response must be 24 zero bytes and the MIC must be present.
  const lm = serverTime ? Buffer.alloc(24) : lmv2Response(key, type2.challenge, clientChallenge);

  const head = Buffer.alloc(TYPE3_HEADER);
  SIGNATURE.copy(head);
  head.writeUInt32LE(3, 8);
  const payload: Buffer[] = [];
  let offset = TYPE3_HEADER;
  const field = (at: number, value: Buffer) => {
    head.writeUInt16LE(value.length, at);
    head.writeUInt16LE(value.length, at + 2);
    head.writeUInt32LE(offset, at + 4);
    payload.push(value);
    offset += value.length;
  };
  field(28, utf16(credentials.domain));
  field(36, utf16(credentials.username));
  field(44, Buffer.alloc(0));
  field(12, lm);
  field(20, response);
  field(52, Buffer.alloc(0));
  head.writeUInt32LE((type2.flags & (CLIENT_FLAGS | TARGET_INFO_FLAG)) >>> 0, 60);
  VERSION.copy(head, 64);
  const message = Buffer.concat([head, ...payload]);
  // Without key exchange the exported session key is the NTLMv2 session base key.
  if (serverTime) hmacMd5(sessionBaseKey, type1, type2.raw, message).copy(message, MIC_OFFSET);
  return message;
}

/** Reads one DER element at `at`. */
function der(b: Buffer, at: number): { start: number; end: number } {
  let len = b[at + 1];
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = b.readUIntBE(start, n);
    start += n;
  }
  return { start, end: start + len };
}

/** RFC 5929: the certificate's own signature hash, with MD5/SHA-1 upgraded to SHA-256. */
function certificateHashName(cert: Buffer): 'sha256' | 'sha384' | 'sha512' {
  const tbs = der(cert, der(cert, 0).start);
  const alg = der(cert, tbs.end);
  const hex = cert.subarray(alg.start, alg.end).toString('hex');
  // sha384/512WithRSA, ecdsa-with-SHA384/512, then the hash OIDs found inside RSASSA-PSS parameters.
  if (/2a864886f70d01010c|2a8648ce3d040303|608648016503040202/.test(hex)) return 'sha384';
  if (/2a864886f70d01010d|2a8648ce3d040304|608648016503040203/.test(hex)) return 'sha512';
  return 'sha256';
}

/** MsvAvChannelBindings value for a TLS connection to a server presenting this certificate. */
export function channelBindingHash(certDer: Buffer): Buffer {
  return endPointBinding(createHash(certificateHashName(certDer)).update(certDer).digest());
}

/** MD5 of a gss_channel_bindings_struct carrying tls-server-end-point (RFC 5929). */
export function endPointBinding(certHash: Buffer): Buffer {
  const data = Buffer.concat([Buffer.from('tls-server-end-point:'), certHash]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(data.length, 16);
  return createHash('md5').update(head).update(data).digest();
}

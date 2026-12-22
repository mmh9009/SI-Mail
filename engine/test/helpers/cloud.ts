/** Stand-ins for the services outside mail: an OAuth provider, a decision API and an update site. */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { NATIVE } from '../../src/config.ts';
import { signedText } from '../../src/update.ts';

export async function serve(handler: (url: URL, body: string, req: http.IncomingMessage) => { status?: number; headers?: Record<string, string>; body?: string | Buffer }) {
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const d of req) raw += d;
    const r = handler(new URL(req.url!, 'http://x'), raw, req);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
    res.end(r.body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export async function startOAuth(email: string, token: string) {
  const state = { refresh: 'refresh-1', revoked: false, grants: [] as string[] };
  let challenge = '';
  const s = await serve((url, body) => {
    if (url.pathname === '/auth') {
      challenge = url.searchParams.get('code_challenge')!;
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('state', url.searchParams.get('state')!);
      back.searchParams.set('code', 'the-code');
      return { status: 302, headers: { location: back.href } };
    }
    const p = new URLSearchParams(body);
    state.grants.push(p.get('grant_type')!);
    const good = p.get('grant_type') === 'authorization_code'
      ? p.get('code') === 'the-code' && createHash('sha256').update(p.get('code_verifier')!).digest('base64url') === challenge
      : p.get('refresh_token') === state.refresh && !state.revoked;
    if (!good) return { status: 400, body: JSON.stringify({ error: 'invalid_grant', error_description: 'expired' }) };
    if (p.get('grant_type') === 'refresh_token') state.refresh = `${state.refresh}x`;
    return { body: JSON.stringify({ access_token: token, refresh_token: state.refresh, expires_in: 3600, id_token: `h.${Buffer.from(JSON.stringify({ email, preferred_username: email })).toString('base64url')}.s` }) };
  });
  return { ...s, state };
}

/** Answers both wire formats. `judge` returns the choice or probability for a question name. */
export async function startDecide(judge: (name: string, email: string) => string | number) {
  const seen: { headers: http.IncomingHttpHeaders; body: any }[] = [];
  const s = await serve((url, raw, req) => {
    if (url.pathname === '/models') return { body: JSON.stringify({ models: [{ name: 'jev-latest' }] }) };
    const body = JSON.parse(raw);
    seen.push({ headers: req.headers, body });
    if (req.headers.authorization !== 'Bearer good-key') return { status: 401, body: JSON.stringify({ error: { message: 'bad key' } }) };
    if (Array.isArray(body.questions)) {
      const email = body.input[1].content;
      return { body: JSON.stringify({ model: body.model, usage: {}, answers: body.questions.map((q: any) => {
        const v = judge(q.name, email);
        return v === 'REFUSE' ? { type: 'refusal', name: q.name } : q.type === 'predicate' ? { type: 'predicate', name: q.name, probability: v }
          : { type: 'choice', name: q.name, choice: v, confidence: 0.9, probabilities: [{ value: v, probability: 0.9 }] };
      }) }) };
    }
    return { body: JSON.stringify({ model: body.model, answers: Object.fromEntries(Object.entries<any>(body.questions).map(([name, q]) => {
      const v = judge(name, body.state.email);
      return [name, v === 'REFUSE' ? { type: 'refusal' } : q.type === 'noul' ? { type: 'noul', noul: v } : { type: 'choice', choice: v, confidence: 0.8, probabilities: { [v]: 0.9 } }];
    })) }) };
  });
  return { ...s, seen };
}

export const newKey = () => { const k = generateKeyPairSync('ed25519'); return { key: k.privateKey, publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }; };

export function makeRelease(version: string, files: Record<string, string | Buffer>, key: KeyObject, native = NATIVE) {
  const data = gzipSync(JSON.stringify({ version, native, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString('base64')])) }));
  const sha256 = createHash('sha256').update(data).digest('hex');
  return { data, package: { url: 'pack.gz', sha256, signature: sign(null, signedText(version, sha256), key).toString('base64') } };
}
export async function startUpdates() {
  const site: { manifest: unknown; data: Buffer } = { manifest: {}, data: Buffer.alloc(0) };
  const s = await serve((url) => (url.pathname === '/update.json' ? { body: JSON.stringify(site.manifest) } : { body: site.data }));
  return { ...s, site };
}

import type { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { ChunkFrame } from '../../shared/types.ts';

/** Chrome native messaging: 4-byte little-endian length + UTF-8 JSON. */
const MAX_IN = 80 * 1024 * 1024;
/** UTF-16 units per part. Worst case is 3 bytes each after re-escaping, comfortably below Chrome's 1 MB cap. */
const PART = 250_000;

export function readFrames(input: Readable, onMessage: (m: unknown) => void, onEnd: () => void): void {
  let chunks: Buffer[] = [];
  let size = 0;
  let need: number | null = null;
  const take = (n: number): Buffer => {
    const all = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
    chunks = all.length > n ? [all.subarray(n)] : [];
    size -= n;
    return all.subarray(0, n);
  };
  input.on('data', (d: Buffer) => {
    chunks.push(d);
    size += d.length;
    for (;;) {
      if (need === null) {
        if (size < 4) return;
        need = take(4).readUInt32LE(0);
        if (need > MAX_IN) { onEnd(); return; }
      }
      if (size < need) return;
      const body = take(need);
      need = null;
      let msg: unknown;
      try { msg = JSON.parse(body.toString('utf8')); } catch { continue; }
      onMessage(msg);
    }
  });
  input.on('end', onEnd);
  input.on('error', onEnd);
}

export function writeFrame(output: Writable, message: unknown): void {
  const json = JSON.stringify(message);
  if (json.length <= PART) return writeRaw(output, json);
  const n = Math.ceil(json.length / PART);
  const chunk = randomUUID();
  for (let i = 0; i < n; i++) {
    const frame: ChunkFrame = { chunk, i, n, data: json.slice(i * PART, (i + 1) * PART) };
    writeRaw(output, JSON.stringify(frame));
  }
}

function writeRaw(output: Writable, json: string): void {
  const body = Buffer.from(json, 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  output.write(Buffer.concat([head, body]));
}

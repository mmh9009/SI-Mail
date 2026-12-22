import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EngineEvents, RpcRequest } from '../../shared/types.ts';
import { appConfig, type AppConfig } from './config.ts';
import { Engine } from './engine.ts';
import { toMailError } from './errors.ts';
import { readFrames, writeFrame } from './framing.ts';
import { memoryVault, Store, systemVault } from './store.ts';

// stdout is the protocol channel: anything a library prints there would corrupt it.
console.log = console.info = console.debug = console.error;

const send = (m: unknown) => writeFrame(process.stdout, m);
const emit = <E extends keyof EngineEvents>(event: E, data: EngineEvents[E]) => send({ event, data });

const vault = process.env.SI_MAIL_TEST_VAULT === 'memory' ? memoryVault() : await systemVault();
const testConfig = process.env.SI_MAIL_TEST_CONFIG;
const config: AppConfig = testConfig ? JSON.parse(readFileSync(testConfig, 'utf8')) as AppConfig : appConfig;
// Installed copies run from <base>/engine/engine.mjs, next to <base>/extension.
const base = dirname(dirname(fileURLToPath(import.meta.url)));
const engine = new Engine(new Store(), vault, emit, { config, base: existsSync(join(base, 'extension/manifest.json')) && existsSync(join(base, 'engine/engine.mjs')) ? base : undefined });

async function onMessage(raw: unknown): Promise<void> {
  const req = raw as RpcRequest;
  if (typeof req?.id !== 'string' || typeof req.method !== 'string') return;
  try {
    const result = await engine.handle(req.method, req.params as never);
    send({ id: req.id, ok: true, result });
  } catch (e) {
    const err = toMailError(e);
    send({ id: req.id, ok: false, error: { code: err.code, message: err.message } });
  }
}

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 2000).unref();
  await engine.stop();
  process.exit(0);
}

process.stdout.on('error', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', (e as Error)?.message));

readFrames(process.stdin, (m) => void onMessage(m), () => void stop());
void engine.start();

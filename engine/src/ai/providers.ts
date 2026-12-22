import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { AiProviderId } from '../../../shared/types.ts';
import { MailError } from '../errors.ts';
import type { Prompt } from './prompts.ts';

export interface AiConnection { provider: AiProviderId; key: string; baseUrl?: string }
export interface AiCall extends AiConnection { model: string; prompt: Prompt; signal: AbortSignal; onDelta: (text: string) => void }

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta';
const REFUSED = 'The model declined to process this text';
const TRUNCATED = '\n\n[…]';

export function checkedUrl(baseUrl?: string): string | undefined {
  if (!baseUrl) return undefined;
  let u: URL;
  try { u = new URL(baseUrl); } catch { throw new MailError('invalid', 'The API address is not a valid URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new MailError('invalid', 'The API address must use https');
  return baseUrl.replace(/\/+$/, '');
}

const anthropic = (c: AiConnection) => new Anthropic({ apiKey: c.key, authToken: null, baseURL: checkedUrl(c.baseUrl) ?? 'https://api.anthropic.com' });
/** DeepSeek speaks OpenAI's chat API, so both share the client and the runner. */
const OPENAI_URLS = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com' };
const openai = (c: AiConnection) => new OpenAI({ apiKey: c.key, baseURL: checkedUrl(c.baseUrl) ?? OPENAI_URLS[c.provider as keyof typeof OPENAI_URLS] });

async function gemini(c: AiConnection, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${checkedUrl(c.baseUrl) ?? GEMINI_URL}/${path}`, {
    ...init, headers: { 'content-type': 'application/json', 'x-goog-api-key': c.key },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    const message = body?.error?.message ?? `Gemini error ${res.status}`;
    throw new MailError(res.status === 401 || res.status === 403 || /api key/i.test(message) ? 'ai_key' : 'ai', message);
  }
  return res;
}

/** Yields the JSON payload of each SSE event. */
async function* sse(res: Response): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body!) {
    buf += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const l of lines) if (l.startsWith('data:')) yield JSON.parse(l.slice(5));
  }
  if (buf.startsWith('data:')) yield JSON.parse(buf.slice(5));
}

async function runAnthropic(c: AiCall): Promise<string> {
  // `effort` exists on the Claude 5 family. Server-side refusal fallback exists on the listed models only.
  const isV5 = /^claude-(opus|sonnet|haiku|fable)-5/.test(c.model);
  const canFallback = !c.baseUrl && /^claude-(opus-5|sonnet-5-[56]|fable-5-[12])/.test(c.model);
  const stream = anthropic(c).beta.messages.stream({
    model: c.model, max_tokens: 16_000, system: c.prompt.system,
    messages: [{ role: 'user', content: c.prompt.user }],
    ...(isV5 ? { output_config: { effort: c.prompt.tier === 'fast' ? 'low' as const : 'medium' as const } } : {}),
    ...(canFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  }, { signal: c.signal });
  let text = '';
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { text += ev.delta.text; c.onDelta(ev.delta.text); }
  }
  const { stop_reason } = await stream.finalMessage();
  if (stop_reason === 'refusal') throw new MailError('ai', REFUSED);
  return stop_reason === 'max_tokens' ? text + TRUNCATED : text;
}

async function runOpenAi(c: AiCall): Promise<string> {
  // DeepSeek thinks at high effort unless told otherwise. A gateway may not accept these fields.
  const effort = c.provider === 'deepseek' && !c.baseUrl
    ? (c.prompt.tier === 'fast' ? { thinking: { type: 'disabled' } } : { reasoning_effort: 'low' as const }) : {};
  const stream = await openai(c).chat.completions.create({
    ...effort, model: c.model, stream: true,
    messages: [{ role: 'system', content: c.prompt.system }, { role: 'user', content: c.prompt.user }],
  }, { signal: c.signal });
  let text = '', refused = false, cut = false;
  for await (const part of stream) {
    const choice = part.choices[0];
    if (choice?.delta?.content) { text += choice.delta.content; c.onDelta(choice.delta.content); }
    if (choice?.delta?.refusal || choice?.finish_reason === 'content_filter') refused = true;
    if (choice?.finish_reason === 'length') cut = true;
    // DeepSeek's own reasons for stopping half way.
    const reason: string | null | undefined = choice?.finish_reason;
    if (reason === 'insufficient_system_resource' || reason === 'aborted') throw new MailError('ai', 'The service stopped before the answer was complete. Try again.');
  }
  if (refused) throw new MailError('ai', REFUSED);
  return cut ? text + TRUNCATED : text;
}

type GeminiChunk = {
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
};

async function runGemini(c: AiCall): Promise<string> {
  const res = await gemini(c, `models/${encodeURIComponent(c.model)}:streamGenerateContent?alt=sse`, {
    method: 'POST', signal: c.signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: c.prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: c.prompt.user }] }],
    }),
  });
  let text = '', cut = false;
  for await (const ev of sse(res) as AsyncGenerator<GeminiChunk>) {
    const cand = ev.candidates?.[0];
    const delta = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    if (delta) { text += delta; c.onDelta(delta); }
    if (ev.promptFeedback?.blockReason) throw new MailError('ai', REFUSED);
    if (cand?.finishReason === 'MAX_TOKENS') cut = true;
    else if (cand?.finishReason && cand.finishReason !== 'STOP') throw new MailError('ai', `${REFUSED} (${cand.finishReason})`);
  }
  return cut ? text + TRUNCATED : text;
}

export function toAiError(e: unknown, signal?: AbortSignal): MailError {
  if (signal?.aborted) return new MailError('cancelled', 'Cancelled');
  if (e instanceof MailError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof OpenAI.AuthenticationError
    || e instanceof Anthropic.PermissionDeniedError || e instanceof OpenAI.PermissionDeniedError) return new MailError('ai_key', e.message);
  if (e instanceof Anthropic.APIConnectionError || e instanceof OpenAI.APIConnectionError
    || (e instanceof TypeError && e.message === 'fetch failed')) return new MailError('network', 'Could not reach the AI service');
  return new MailError('ai', (e as Error)?.message ?? String(e), { cause: e });
}

const RUNNERS = { anthropic: runAnthropic, openai: runOpenAi, gemini: runGemini, deepseek: runOpenAi };

export async function runAi(c: AiCall): Promise<string> {
  try {
    const text = (await RUNNERS[c.provider](c)).trim();
    if (!text) throw new MailError('ai', 'The model returned an empty answer');
    return text;
  } catch (e) { throw toAiError(e, c.signal); }
}

export async function listModels(c: AiConnection): Promise<string[]> {
  try {
    if (c.provider === 'gemini') {
      const body = await (await gemini(c, 'models?pageSize=1000')).json() as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
      return (body.models ?? []).filter((m) => m.supportedGenerationMethods?.includes('generateContent')).map((m) => m.name.replace(/^models\//, '')).sort();
    }
    const ids: string[] = [];
    if (c.provider === 'anthropic') { for await (const m of anthropic(c).models.list()) ids.push(m.id); return ids; }
    for await (const m of openai(c).models.list()) ids.push(m.id);
    // OpenAI's own list mixes in models that cannot chat.
    return (c.baseUrl ? ids : ids.filter((id) => !/embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcribe|sora/.test(id))).sort();
  } catch (e) { throw toAiError(e); }
}

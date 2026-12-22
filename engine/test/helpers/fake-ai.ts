import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Seen { url: string; headers: http.IncomingHttpHeaders; body: any }

/** Speaks just enough of the three streaming APIs. `answer` picks the reply from the user prompt. */
export async function startFakeAi(answer: (prompt: string) => string) {
  const seen: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const d of req) raw += d;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ url: req.url!, headers: req.headers, body });
    const key = req.headers['x-api-key'] ?? req.headers['x-goog-api-key'] ?? req.headers.authorization?.replace('Bearer ', '');
    const json = (status: number, x: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
    if (key !== 'good-key') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    if (req.method === 'GET') return json(200, req.url!.includes('pageSize')
      ? { models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }
      : { object: 'list', data: [{ id: 'model-b' }, { id: 'model-a' }], has_more: false });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (x: unknown, event?: string) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(x)}\n\n`);
    if (req.url!.includes('/messages')) {
      const text = answer(body.messages[0].content);
      const ev = (x: { type: string }) => send(x, x.type);
      ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } } as never);
      ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as never);
      for (const t of pieces(text)) ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } as never);
      ev({ type: 'content_block_stop', index: 0 } as never);
      ev({ type: 'message_delta', delta: { stop_reason: text === 'REFUSE' ? 'refusal' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } } as never);
      ev({ type: 'message_stop' });
    } else if (req.url!.includes('streamGenerateContent')) {
      for (const t of pieces(answer(body.contents[0].parts[0].text))) send({ candidates: [{ content: { parts: [{ text: t }] } }] });
      send({ candidates: [{ finishReason: 'STOP' }] });
    } else {
      for (const t of pieces(answer(body.messages[1].content))) send({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
      send({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.write('data: [DONE]\n\n');
    }
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const pieces = (s: string) => s.match(/[\s\S]{1,7}/g) ?? [];

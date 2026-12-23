import { afterEach, expect, test } from 'bun:test';
import { createApp } from '../src/api/app';
import { informationEdge } from '../src/api/information-edge';
import { loadEnv, setEnvForTests } from '../src/config/env';
import { askOpus, model, requestBudget } from '../src/ai/provider';
import { askSchema, replySchema, type AIRequest, type QuoteIntent } from '../src/ai/contract';

const setup = { DATA_ONLY: 'true', ROUTING_ENABLED: 'false', KERB_AI_ENABLED: 'true', PPQ_API_KEY: 'local-test-value-only', ENABLED_TICKERS: 'AAPL,TSLA' };
const origin = 'https://kerbfi.com';
const sample: QuoteIntent = { kind: 'quote', ticker: 'AAPL', amount: '1000', target: '3', network: 'any', issuer: 'any' };
const question = 'Will $1,000 cover 3 shares of Apple?';
const result = async () => sample;
const headers = { 'content-type': 'application/json', origin };
const post = (data: unknown, changes: Record<string,string> = {}, path = '/v1/ai') =>
  new Request(origin + path, { method: 'POST', headers: { ...headers, ...changes }, body: JSON.stringify(data) });
const stop = new AbortController().signal;
const envelope = (reply: unknown, m = model, reason = 'stop') => Response.json({
  model: m, choices: [{ finish_reason: reason, message: { content: JSON.stringify(reply) } }],
});

setEnvForTests({ DATA_ONLY: 'true', ROUTING_ENABLED: 'false' });
afterEach(() => setEnvForTests({}));

test('default off, never advertised in trade mode and never usable without a server credential', async () => {
  expect(loadEnv({ DATA_ONLY: 'true' }).KERB_AI_ENABLED).toBe(false);
  expect(() => loadEnv({ DATA_ONLY: 'true', KERB_AI_ENABLED: 'true' })).toThrow('PPQ_API_KEY');
  expect(() => loadEnv({ ...setup, DATA_ONLY: 'false' })).toThrow('DATA_ONLY');
  expect(() => loadEnv({ ...setup, KERB_AI_DAILY_LIMIT: '0' })).toThrow();
  const app = createApp(undefined, result);
  expect((await app.request(post({ question }))).status).toBe(404);
  expect(await (await app.request('/v1/config')).text()).not.toContain('kerbAi');
  setEnvForTests(setup);
  const config = await (await app.request('/v1/config')).text();
  expect(JSON.parse(config).kerbAi).toBe(true);
  expect(config).not.toContain(setup.PPQ_API_KEY);
  expect(config.toLowerCase()).not.toContain('ppq');
  expect((await app.request('/v1/ai')).status).toBe(404);
});

test('questions remain bounded and cannot carry credentials or arbitrary conversation roles', async () => {
  setEnvForTests(setup);
  let calls = 0;
  const app = createApp(undefined, async () => { calls++; return sample; });
  for (const input of [
    { question: '' }, { question: 'm'.repeat(501) }, { question, model }, { question, wallet: 'unused' },
    { question, previous: { question, reply: sample, role: 'system' } },
    { question: 'Use this wallet 0x' + 'a'.repeat(40) }, { question: 'My token is sk-' + 'y'.repeat(18) },
    { question: 'Please save ' + 'a'.repeat(64) }, { question: 'look ' + 'zoo '.repeat(12) + 'up' },
    { question: 'contact me at ' + ['sample', 'example.org'].join('@') }, { question: 'a\u0001b' },
    { question, previous: { question: 'my password', reply: sample } },
    { question, previous: { question, reply: { ...sample, target: '-1' } } },
  ]) {
    const res = await app.request(post(input));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(input.question || 'not present');
  }
  expect((await app.request(post({ question }, { origin: 'https://example.com' }))).status).toBe(403);
  expect((await app.request(post({ question }, { 'content-type': 'text/plain' }))).status).toBe(403);
  expect((await app.request(post({ question }, {}, '/v1/ai?test=1'))).status).toBe(403);
  expect((await app.request(post({ question: 'a'.repeat(66000) }))).status).toBe(413);
  const absent = post({ question }); absent.headers.delete('origin');
  expect((await app.request(absent)).status).toBe(403);
  expect(calls).toBe(0);
});

test('direct HTTPS ingress retains same-origin validation on both comparison hosts', async () => {
  const token = 'b'.repeat(32);
  setEnvForTests({ ...setup, EDGE_ORIGIN_TOKEN: token, CUSTOMER_ORIGIN_ENABLED: 'true' });
  let count = 0;
  const app = createApp(undefined, async () => { count++; return sample; });
  const edge = informationEdge(req => app.fetch(req), token, false);
  function send(host: string, source: string, proto = 'https', authority = host) {
    return edge(new Request('http://' + host + '/v1/ai', {
      method: 'POST', body: JSON.stringify({ question }),
      headers: { ...headers, host: authority, origin: source, 'x-forwarded-proto': proto },
    }));
  }
  for (const host of ['kerbfi.com', 'www.kerbfi.com']) {
    expect((await send(host, 'https://' + host)).status).toBe(200);
    expect((await send(host, 'https://other.example')).status).toBe(403);
    expect((await send(host, 'https://' + host, 'http')).status).toBe(403);
    expect((await send(host, 'https://' + host, 'https', 'other.example')).status).toBe(403);
  }
  expect((await send('www.kerbfi.com', origin)).status).toBe(403);
  expect((await send('other.example', 'https://other.example')).status).toBe(403);
  expect(count).toBe(2);
});

test('the information edge keeps origin, region and server authentication restrictions', async () => {
  const token = 'a'.repeat(32);
  setEnvForTests({ ...setup, TRUST_GEO_HEADER: 'true', EDGE_ORIGIN_TOKEN: token });
  let count = 0;
  const app = createApp(undefined, async input => { count++; expect(input).toEqual({ question }); return sample; });
  const edge = informationEdge(req => app.fetch(req), token, true);
  const proxy = { 'x-kerb-origin-token': token };
  expect((await edge(post({ question }))).status).toBe(401);
  expect((await edge(new Request(origin+'/v1/ai'))).status).toBe(404);
  expect((await edge(post({ question },proxy,'/v1/ai?unused=1'))).status).toBe(404);
  expect((await edge(post({ question },{ ...proxy, 'cf-ipcountry': 'IR' }))).status).toBe(451);
  expect((await edge(post({ question },{ ...proxy, origin: 'https://other.example' }))).status).toBe(403);
  for (const protocol of ['http','https']) {
    const request = new Request(protocol + '://kerbfi.com/v1/ai', {
      headers: { ...headers, ...proxy, 'cf-ipcountry': 'FR', 'cf-connecting-ip': '192.0.2.25' },
      method: 'POST', body: JSON.stringify({ question }),
    });
    const res = await edge(request);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toEqual(sample);
  }
  expect(count).toBe(2);
});

test('only the approved model and validated previous exchange go to PPQ', async () => {
  setEnvForTests(setup);
  const previous = { question, reply: sample };
  const input: AIRequest = { question: 'What about Solana?', previous };
  const reply = await askOpus(input, setup.PPQ_API_KEY, 5000, stop, async (url, init) => {
    expect(url).toBe('https://api.ppq.ai/v1/chat/completions');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + setup.PPQ_API_KEY);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('anthropic/claude-opus-5.6');
    expect(body.reasoning.effort).toBe('high');
    expect(body.tools).toBeUndefined();
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system','user','assistant','user']);
    expect(body.messages[0].content).toContain('AAPL (Apple)');
    expect(body.messages[0].content).not.toContain('GOOGL');
    expect(body.messages[1].content).toBe(question);
    expect(body.messages[3].content).toBe(input.question);
    expect(String(init.body)).not.toContain(setup.PPQ_API_KEY);
    return envelope({ ...sample, network: 'Solana', text: 'discarded text' });
  });
  expect(reply).toEqual({ ...sample, network: 'Solana' });
  const answer = { kind: 'answer' as const, text: 'A token may represent a fraction of a share.' };
  const plain = await askOpus({ question }, setup.PPQ_API_KEY, 5000, stop,
    async () => envelope({ ...sample, ...answer, ticker: '', amount: '', target: '' }));
  expect(plain).toEqual(answer);
});

test('unverified replies and provider errors are rejected without forwarding raw messages', async () => {
  setEnvForTests(setup);
  const quote = { ...sample, amount: '100', text: '' };
  for (const response of [
    envelope(quote, 'other'), envelope(quote, model, 'length'), envelope({ ...quote, ticker: 'NVDA' }),
    envelope({ ...quote, amount: '500' }), envelope({ ...quote, target: '1e3' }),
    envelope({ ...quote, amount: '0' }), envelope({ ...quote, network: 'other' }),
    envelope({ ...quote, kind: 'answer', text: 'You can buy this at $90' }),
    envelope({ ...quote, kind: 'answer', text: 'https://other.example' }),
    envelope({ ...quote, endpoint: '/v1/build' }), new Response('bad data'),
    new Response('private error', { status: 503 }),
  ]) {
    await expect(askOpus({ question }, setup.PPQ_API_KEY, 400, stop, async () => response)).rejects.toThrow();
  }
  for (const value of ['-3','5001','0.0000001','Infinity','','$4']) {
    expect(replySchema.safeParse({ ...sample, amount: value }).success).toBe(false);
  }
  expect(askSchema.safeParse({ question, previous: { question, reply: sample } }).success).toBe(true);
  const app = createApp(undefined, async () => { throw new Error('private provider error'); });
  const res = await app.request(post({ question }));
  expect(res.status).toBe(503);
  expect(await res.text()).not.toContain('private provider error');
});

test('per-client, concurrency and daily request limits fail closed even on provider failure', async () => {
  setEnvForTests(setup);
  const app = createApp(undefined, result);
  for (let n=0; n<6; n++) expect((await app.request(post({ question }))).status).toBe(200);
  expect((await app.request(post({ question }))).status).toBe(429);
  const budget = requestBudget();
  const release = budget(4, 100)!;
  expect(budget(4, 100)).toBeFunction();
  expect(budget(4, 100)).toBeFunction();
  expect(budget(4, 100)).toBeNull();
  release();
  const last = budget(4, 100)!; last();
  expect(budget(4, 200)).toBeNull();
  expect(budget(4, 86_400_000)).toBeFunction();
  setEnvForTests({ ...setup, KERB_AI_DAILY_LIMIT: '1' });
  const limited = createApp(undefined, async () => { throw new Error('offline'); });
  expect((await limited.request(post({ question }))).status).toBe(503);
  expect((await limited.request(post({ question }))).status).toBe(429);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHandler, sessionMsFrom, termsVersion } from '../netlify/functions/remote-session.mjs';

const agreed = termsVersion;

// Mirrors the Netlify Blobs calls the handler uses, including conditional writes.
const memoryStore = () => {
  const values = new Map();
  let version = 0;
  return {
    values,
    async setJSON(key, value, { onlyIfNew, onlyIfMatch } = {}) {
      const existing = values.get(key);
      if ((onlyIfNew && existing) || (onlyIfMatch && existing?.etag !== onlyIfMatch)) return { modified: false };
      const etag = `e${++version}`;
      values.set(key, { value: structuredClone(value), etag });
      return { modified: true, etag };
    },
    async get(key) { return structuredClone(values.get(key)?.value ?? null); },
    async getWithMetadata(key) {
      const entry = values.get(key);
      return entry ? { data: structuredClone(entry.value), etag: entry.etag, metadata: {} } : null;
    },
    async delete(key) { values.delete(key); },
  };
};
const url = 'https://remote.jesusintech.com/api/remote-session';
const request = (action, body, token) => new Request(action === 'poll' ? `${url}?id=${body.id}&role=${body.role}` : url, {
  method: action === 'poll' ? 'GET' : 'POST',
  headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(action === 'poll' ? {} : { 'Content-Type': 'application/json' }) },
  ...(action === 'poll' ? {} : { body: JSON.stringify({ action, ...body }) }),
});
const relay = [{ urls: ['turn:turn.example.com:3478'], username: 'u', credential: 'c' }];

test('a one-time code admits one named helper without any access key, signals stay with their owner, and either side can end', async () => {
  const handle = createHandler(memoryStore(), { getIceServers: async () => relay });
  const requested = await handle(request('request', { name: 'Jane Doe', agreed }));
  assert.equal(requested.status, 201);
  const { id, memberKey, code } = await requested.json();
  assert.match(id, /^[A-Za-z0-9_-]{32}$/);
  assert.match(code, /^\d{12}$/);

  const waiting = await (await handle(request('poll', { id, role: 'member' }, memberKey))).json();
  assert.equal(waiting.guideName, null);
  assert.ok(waiting.codeExpiresIn > 0 && waiting.codeExpiresIn <= 5 * 60 * 1000);
  assert.equal((await handle(request('ice', { id, role: 'member' }, memberKey))).status, 409);
  assert.equal((await handle(request('offer', { id, role: 'member', description: { type: 'offer', sdp: 'x' } }, memberKey))).status, 400);

  // Joining without a helper name is rejected so the sharer always sees who is connecting.
  assert.equal((await handle(request('join', { code, name: '   ' }))).status, 400);
  const spaced = code.replace(/(\d{3})(?=\d)/g, '$1 ');
  const joined = await handle(request('join', { code: spaced, name: 'Alex' }));
  assert.equal(joined.status, 200);
  const { guideKey, guideName, memberName } = await joined.json();
  assert.equal(guideName, 'Alex');
  assert.equal(memberName, 'Jane Doe', 'the helper is told who is sharing');
  assert.equal((await handle(request('join', { code, name: 'Someone Else' }))).status, 404, 'codes work once');

  const named = await (await handle(request('poll', { id, role: 'guide' }, guideKey))).json();
  assert.equal(named.memberName, 'Jane Doe');
  assert.equal(named.guideName, 'Alex');
  assert.ok(named.expiresIn > 0 && named.expiresIn <= 2 * 60 * 60 * 1000, 'default session is at most two hours');
  assert.deepEqual((await (await handle(request('ice', { id, role: 'member' }, memberKey))).json()).iceServers, relay);

  assert.equal((await handle(request('poll', { id, role: 'guide' }, 'wrong'))).status, 403);
  assert.equal((await handle(request('poll', { id, role: 'guide' }, memberKey))).status, 403);
  const offer = { type: 'offer', sdp: 'candidate offer' };
  const sentOffer = await handle(request('offer', { id, role: 'member', description: offer }, memberKey));
  assert.equal(sentOffer.status, 200);
  const { signalId } = await sentOffer.json();
  assert.equal((await (await handle(request('poll', { id, role: 'guide' }, guideKey))).json()).signal.description.sdp, offer.sdp);
  assert.equal((await (await handle(request('poll', { id, role: 'member' }, memberKey))).json()).signal, null);
  const answer = { type: 'answer', sdp: 'candidate answer' };
  assert.equal((await handle(request('answer', { id, role: 'guide', signalId, description: answer }, guideKey))).status, 200);
  assert.equal((await (await handle(request('poll', { id, role: 'member' }, memberKey))).json()).signal.description.sdp, answer.sdp);
  assert.equal((await handle(request('end', { id, role: 'member' }, memberKey))).status, 200);
  assert.deepEqual(await (await handle(request('poll', { id, role: 'guide' }, guideKey))).json(), { ended: true });
});

test('expired codes and lost claim races are refused', async () => {
  const store = memoryStore();
  const handle = createHandler(store);
  const { code } = await (await handle(request('request', { agreed }))).json();

  // Another person claims the code between our read and our write.
  const realGet = store.getWithMetadata;
  store.getWithMetadata = async key => {
    const entry = await realGet(key);
    await store.setJSON(key, { ...entry.data, used: true });
    return entry;
  };
  assert.equal((await handle(request('join', { code, name: 'Alex' }))).status, 409);
  store.getWithMetadata = realGet;

  const second = await (await handle(request('request', { agreed }))).json();
  for (const [key, entry] of store.values) if (key.startsWith('code/') || key === `session/${second.id}`) entry.value.expires = Date.now() - 1;
  assert.equal((await handle(request('join', { code: second.code, name: 'Alex' }))).status, 404);
  assert.equal((await handle(request('poll', { id: second.id, role: 'member' }, second.memberKey))).status, 410);
});

test('rejects invalid JSON, missing names, and malformed codes', async () => {
  const handle = createHandler(memoryStore());
  assert.equal((await handle(new Request(url, { method: 'POST', body: '{' }))).status, 400);
  assert.equal((await handle(request('join', { code: '1234', name: 'Alex' }))).status, 400);
  assert.equal((await handle(request('join', { code: '123456789012' }))).status, 400);
});

test('oversized requests are refused whatever length they claim, and only the connection fields are passed on', async () => {
  const store = memoryStore();
  const handle = createHandler(store);
  const big = new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '10' }, body: JSON.stringify({ action: 'request', agreed, name: 'x'.repeat(50_000) }) });
  assert.equal((await handle(big)).status, 413);
  assert.equal(store.values.size, 0, 'nothing is stored for a refused request');

  const { id, memberKey, code } = await (await handle(request('request', { name: 'Jane', agreed }))).json();
  const { guideKey } = await (await handle(request('join', { code, name: 'Alex' }))).json();
  const offer = { type: 'offer', sdp: 'candidate offer', smuggled: 'x'.repeat(500) };
  const { signalId } = await (await handle(request('offer', { id, role: 'member', description: offer }, memberKey))).json();
  assert.deepEqual((await (await handle(request('poll', { id, role: 'guide' }, guideKey))).json()).signal.description, { type: 'offer', sdp: 'candidate offer' });
  const answer = { type: 'answer', sdp: 'candidate answer', smuggled: true };
  await handle(request('answer', { id, role: 'guide', signalId, description: answer }, guideKey));
  assert.deepEqual((await (await handle(request('poll', { id, role: 'member' }, memberKey))).json()).signal.description, { type: 'answer', sdp: 'candidate answer' });
});

test('a code is only issued once the sharer accepts the current terms, and the acceptance is recorded', async () => {
  const store = memoryStore();
  const handle = createHandler(store);
  assert.equal((await handle(request('request', { name: 'Jane' }))).status, 400, 'no acceptance');
  assert.equal((await handle(request('request', { name: 'Jane', agreed: '2000-01-01' }))).status, 400, 'an old version');
  assert.equal((await handle(request('request', { name: 'Jane', agreed: true }))).status, 400, 'not a version');
  assert.ok(![...store.values.keys()].length, 'nothing is stored for a refused request');

  const { id } = await (await handle(request('request', { name: 'Jane', agreed }))).json();
  const session = store.values.get(`session/${id}`).value;
  assert.equal(session.termsVersion, termsVersion);
  assert.ok(Math.abs(Date.parse(session.termsAcceptedAt) - Date.now()) < 5000);
});

test('the page sends the same terms version the server requires', async () => {
  const page = await readFile(new URL('../public/remotesession/app.js', import.meta.url), 'utf8');
  assert.match(page, new RegExp(`const TERMS_VERSION = '${termsVersion}'`));
  const html = await readFile(new URL('../public/remotesession/index.html', import.meta.url), 'utf8');
  const [year, month, day] = termsVersion.split('-').map(Number);
  const shown = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  assert.ok(html.includes(`Last updated ${shown}`), `index.html shows "Last updated ${shown}"`);
});

test('the session length is configurable and both sharer and helper names are cleaned', async () => {
  assert.equal(sessionMsFrom({ REMOTE_SESSION_MINUTES: '60' }), 60 * 60 * 1000);
  assert.equal(sessionMsFrom({ REMOTE_SESSION_MINUTES: '1' }), 2 * 60 * 60 * 1000, 'out-of-range falls back to the default');
  assert.equal(sessionMsFrom({}), 2 * 60 * 60 * 1000);

  const handle = createHandler(memoryStore(), { sessionMs: 60 * 60 * 1000 });
  const dirty = '  Bo\u202eb\u0007\t ' + 'x'.repeat(80);
  const dirtyHelper = '  Al\u202eex\u0007\t ' + 'y'.repeat(80);
  const { code } = await (await handle(request('request', { name: dirty, agreed }))).json();
  const joined = await (await handle(request('join', { code, name: dirtyHelper }))).json();
  assert.equal(joined.expiresIn, 60 * 60 * 1000, 'a one-hour session was configured');
  assert.equal(joined.memberName.length, 40, 'the sharer name is capped at 40 characters');
  assert.equal(joined.guideName.length, 40, 'the helper name is capped at 40 characters');
  assert.ok(!/[\u0000-\u001F\u202a-\u202e]/.test(joined.memberName), 'control and direction characters are stripped');
  assert.ok(!/[\u0000-\u001F\u202a-\u202e]/.test(joined.guideName), 'control and direction characters are stripped from helper name');
  assert.ok(joined.memberName.startsWith('Bob'), 'the readable sharer name survives');
  assert.ok(joined.guideName.startsWith('Alex'), 'the readable helper name survives');
});

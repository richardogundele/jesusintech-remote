import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';

// The terms of use a sharer must accept before getting a code. Keep in step with TERMS_VERSION in
// public/remotesession/app.js and the date on the terms in index.html.
export const termsVersion = '2026-12-06';
const codeLifetime = 5 * 60 * 1000;
const sessionLifetime = 2 * 60 * 60 * 1000;
const stunOnly = [{ urls: 'stun:stun.l.google.com:19302' }];
const key = () => randomBytes(24).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => {
  const x = Buffer.from(a || '');
  const y = Buffer.from(b || '');
  return x.length === y.length && timingSafeEqual(x, y);
};
const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  },
});
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{32}$/.test(id);
const validSdp = (value, type) => value?.type === type && typeof value.sdp === 'string' && value.sdp.length > 0 && value.sdp.length <= 32_000;
// Only the two fields a connection needs are stored and passed on to the other person.
const sdpOnly = ({ type, sdp }) => ({ type, sdp });
const newCode = () => Array.from({ length: 12 }, () => randomInt(10)).join('');
// Strip control and direction-override characters and cap the length before storing display names.
const cleanName = value => typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim().slice(0, 40) : '';
const normaliseCode = value => typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
// A conditional write that lost a race reports modified: false.
const lost = result => result && result.modified === false;

// How long a session lasts before the sharer must generate a fresh code. REMOTE_SESSION_MINUTES (5–240) lets
// the operator tune the duration; the default keeps two hours.
export const sessionMsFrom = env => {
  const minutes = Number(env.REMOTE_SESSION_MINUTES);
  return Number.isFinite(minutes) && minutes >= 5 && minutes <= 240 ? minutes * 60 * 1000 : sessionLifetime;
};

// Cloudflare TURN when configured, then a static REMOTE_SESSION_ICE_SERVERS list, then STUN only.
export const iceServersFrom = env => async ttlSeconds => {
  if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_API_TOKEN) {
    try {
      const result = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.CLOUDFLARE_TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: ttlSeconds }),
      });
      if (!result.ok) throw new Error(`TURN credentials request returned ${result.status}`);
      const { iceServers } = await result.json();
      // Browsers block port 53, and without trickle ICE a blocked URL only delays the connection.
      return iceServers.map(server => ({ ...server, urls: [].concat(server.urls).filter(url => !/:53(\?|$)/.test(url)) }));
    } catch (error) { console.error('Could not get TURN credentials', error); }
  }
  if (env.REMOTE_SESSION_ICE_SERVERS) {
    try { return JSON.parse(env.REMOTE_SESSION_ICE_SERVERS); } catch { console.error('REMOTE_SESSION_ICE_SERVERS is not valid JSON'); }
  }
  return stunOnly;
};

// Kept injectable so the signalling and access checks can be tested without a Netlify account.
export const createHandler = (store, { getIceServers = async () => stunOnly, sessionMs = sessionLifetime } = {}) => async request => {
  try {
    if (!['GET', 'POST'].includes(request.method)) return response({ error: 'Method not allowed' }, 405);
    if (Number(request.headers.get('Content-Length') || 0) > 40_000) return response({ error: 'Request too large' }, 413);
    const url = new URL(request.url);
    // The size is checked on what actually arrived, not on what the request said it would send.
    const raw = request.method === 'POST' ? await request.text() : '';
    if (raw.length > 40_000) return response({ error: 'Request too large' }, 413);
    const body = request.method === 'POST' ? JSON.parse(raw) : null;
    if (request.method === 'POST' && (!body || typeof body !== 'object')) return response({ error: 'Invalid request' }, 400);
    const action = request.method === 'GET' ? 'poll' : body?.action;
    const now = Date.now();

    // The sharer starts a session and gets a one-time 12-digit code to share with someone they trust.
    if (action === 'request') {
      if (body.agreed !== termsVersion) return response({ error: 'Please agree to the latest terms of use first. Reload the page if you do not see them.' }, 400);
      const id = key(), memberKey = key(), code = newCode();
      const codeExpires = now + codeLifetime;
      await store.setJSON(`code/${digest(code)}`, { id, expires: codeExpires }, { onlyIfNew: true });
      await store.setJSON(`session/${id}`, {
        memberHash: digest(memberKey), memberName: cleanName(body.name), guideHash: null, guideName: null, codeExpires, expires: codeExpires, ended: false,
        termsVersion, termsAcceptedAt: new Date(now).toISOString(),
      }, { onlyIfNew: true });
      console.log('Remote session terms accepted', { session: id.slice(0, 8), termsVersion });
      return response({ id, memberKey, code, codeExpiresIn: codeLifetime }, 201);
    }

    // Anyone with the one-time code and their name can connect. Each code works once.
    if (action === 'join') {
      const helperName = cleanName(body.name);
      if (!helperName) return response({ error: 'Enter your name so the other person knows who is connecting.' }, 400);
      const code = normaliseCode(body.code);
      if (!/^\d{12}$/.test(code)) return response({ error: 'Enter the 12-digit code' }, 400);
      const codeKey = `code/${digest(code)}`;
      const entry = await store.getWithMetadata(codeKey, { type: 'json' });
      if (!entry?.data || entry.data.used || entry.data.expires < now) return response({ error: 'That code is not valid. Ask for a new one.' }, 404);
      if (lost(await store.setJSON(codeKey, { ...entry.data, used: true }, { onlyIfMatch: entry.etag }))) return response({ error: 'That code has already been used' }, 409);
      await store.delete(codeKey);
      const sessionKey = `session/${entry.data.id}`;
      const session = await store.get(sessionKey, { type: 'json' });
      if (!session || session.ended || session.guideHash) return response({ error: 'That code is not valid. Ask for a new one.' }, 404);
      const guideKey = key();
      await store.setJSON(sessionKey, { ...session, guideHash: digest(guideKey), guideName: helperName, expires: now + sessionMs });
      return response({ id: entry.data.id, guideKey, guideName: helperName, memberName: session.memberName || '', expiresIn: sessionMs });
    }

    const data = request.method === 'GET' ? {
      id: url.searchParams.get('id'), role: url.searchParams.get('role'),
    } : body;
    if (!validId(data.id) || !['guide', 'member'].includes(data.role)) return response({ error: 'Invalid session' }, 400);
    const sessionKey = `session/${data.id}`;
    const session = await store.get(sessionKey, { type: 'json' });
    if (!session || session.expires < now) return response({ error: session?.guideHash ? 'Session expired' : 'Code expired' }, 410);
    const secret = request.headers.get('Authorization')?.replace(/^Bearer /, '') || '';
    const expected = data.role === 'guide' ? session.guideHash : session.memberHash;
    if (!expected || !equal(digest(secret), expected)) return response({ error: 'Session access denied' }, 403);
    const timing = session.guideHash ? { expiresIn: session.expires - now } : { codeExpiresIn: session.codeExpires - now };

    if (action === 'poll') {
      if (session.ended) return response({ ended: true });
      const source = data.role === 'guide' ? 'offer' : 'answer';
      const signal = await store.get(`${source}/${data.id}`, { type: 'json' });
      return response({ ended: false, guideName: session.guideName, memberName: session.memberName || '', ...timing, signal });
    }
    if (session.ended) return response({ error: 'Session ended' }, 410);
    // Relay credentials are only issued once a helper has joined with the valid one-time code.
    if (action === 'ice') {
      if (!session.guideHash) return response({ error: 'Waiting for the other person to connect' }, 409);
      return response({ iceServers: await getIceServers(Math.ceil((session.expires - now) / 1000) + 300) });
    }
    if (action === 'offer' && data.role === 'member' && session.guideHash && validSdp(data.description, 'offer')) {
      const signalId = key();
      await store.delete(`answer/${data.id}`);
      await store.setJSON(`offer/${data.id}`, { signalId, description: sdpOnly(data.description) });
      return response({ signalId });
    }
    if (action === 'answer' && data.role === 'guide' && validSdp(data.description, 'answer') && validId(data.signalId)) {
      const offer = await store.get(`offer/${data.id}`, { type: 'json' });
      if (!offer || offer.signalId !== data.signalId) return response({ error: 'Offer changed' }, 409);
      await store.setJSON(`answer/${data.id}`, { signalId: data.signalId, description: sdpOnly(data.description) });
      return response({ ok: true });
    }
    if (action === 'end') {
      await store.setJSON(sessionKey, { ...session, ended: true });
      await Promise.all([store.delete(`offer/${data.id}`), store.delete(`answer/${data.id}`)]);
      return response({ ok: true });
    }
    return response({ error: 'Invalid action' }, 400);
  } catch (error) {
    if (error instanceof SyntaxError) return response({ error: 'Invalid JSON' }, 400);
    console.error('Remote session request failed', error);
    return response({ error: 'Service unavailable' }, 503);
  }
};

export default request => createHandler(getStore({ name: 'remote-session-signal', consistency: 'strong' }), {
  getIceServers: iceServersFrom(process.env),
  sessionMs: sessionMsFrom(process.env),
})(request);

export const config = {
  path: '/api/remote-session',
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

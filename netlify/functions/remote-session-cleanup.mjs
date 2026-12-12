import { getStore } from '@netlify/blobs';

export default async () => {
  const store = getStore({ name: 'remote-session-signal', consistency: 'strong' });
  let deleted = 0;
  for await (const page of store.list({ prefix: 'session/', paginate: true })) {
    for (const { key } of page.blobs) {
      const session = await store.get(key, { type: 'json' });
      if (!session || session.expires >= Date.now()) continue;
      const id = key.slice('session/'.length);
      await Promise.all([store.delete(key), store.delete(`offer/${id}`), store.delete(`answer/${id}`)]);
      deleted += 1;
    }
  }
  // Unused join codes point at a session but are stored under their own hashed key.
  for await (const page of store.list({ prefix: 'code/', paginate: true })) {
    for (const { key } of page.blobs) {
      const code = await store.get(key, { type: 'json' });
      if (code && code.expires >= Date.now()) continue;
      await store.delete(key);
      deleted += 1;
    }
  }
  return new Response(JSON.stringify({ deleted }), { headers: { 'Content-Type': 'application/json' } });
};

export const config = { schedule: '17 3 * * *' };

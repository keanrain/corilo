import { createHash } from 'node:crypto';

// Public Connection Fetch route inherits Harness authentication and Host/Origin checks.
// The Files.md workspace talks to its own routes (workspace-api.mjs); this one only
// identifies the notes library so the page can detect that it was switched.
export function registerNotesApi(ctx, store, options = {}) {
  const libraryId = createHash('sha256').update(store.root).digest('hex');
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/corilo-notes/identity', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response('JSON required', { status: 415 });
      try { await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }
      const value = {
        id: libraryId,
        interface: 'filesmd',
        ...(options.workspace ? { workspaceId: options.workspace.identity, namedCopy: true } : {}),
        ...(options.toolModules ? { toolModules: options.toolModules } : {}),
      };
      return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } });
    },
  }));
}

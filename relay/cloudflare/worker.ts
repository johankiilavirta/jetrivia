import { DurableObject } from 'cloudflare:workers';
import { RoomCore, starterGameInfo } from '../core/roomCore.js';

// Cloudflare entry point. One Durable Object per room code (500-999); a
// room's object is created near whoever first reaches it, so it lives close
// to the host. Clients connect with `?room=NNN` to join a specific room, or
// with no room to host, in which case we allocate a free code here.

const RELAY_ROOM_MIN = 500;
const RELAY_ROOM_MAX = 999;
const ALLOCATION_ATTEMPTS = 25;

export interface Env {
  ROOMS: DurableObjectNamespace<RoomDO>;
  /** The Expo web export (see wrangler.jsonc `assets`). */
  ASSETS: Fetcher;
  /** New WebSocket connections per client IP (see wrangler.jsonc `ratelimits`). */
  CONNECT_LIMITER?: RateLimit;
  /** The deployed commit, passed with `wrangler deploy --var GIT_SHA:...`. */
  GIT_SHA?: string;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET',
};

function isRelayCode(code: number): boolean {
  return Number.isInteger(code) && code >= RELAY_ROOM_MIN && code <= RELAY_ROOM_MAX;
}

export class RoomDO extends DurableObject<Env> {
  private core: RoomCore | null = null;

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const url = new URL(request.url);
    const code = Number(url.searchParams.get('room'));
    if (!isRelayCode(code)) return new Response('Invalid room code', { status: 400 });

    const core = this.core ?? new RoomCore({
      code,
      onClosed: () => { if (this.core === core) this.core = null; },
    });
    this.core = core;

    if (url.searchParams.get('claim') === '1' && !core.claim()) {
      return new Response('Room code in use', { status: 409 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    const peerId = core.connect(server, url.searchParams.get('v'));
    if (peerId != null) {
      server.addEventListener('message', (event) => {
        if (typeof event.data === 'string') core.message(peerId, event.data);
      });
      server.addEventListener('close', () => core.disconnect(peerId));
      server.addEventListener('error', () => core.disconnect(peerId));
    }
    return new Response(null, { status: 101, webSocket: client });
  }
}

function roomStub(env: Env, code: number): DurableObjectStub<RoomDO> {
  return env.ROOMS.get(env.ROOMS.idFromName(String(code)));
}

function forward(request: Request, code: number, claim: boolean): Request {
  const target = new URL('https://room.internal/');
  target.searchParams.set('room', String(code));
  if (claim) target.searchParams.set('claim', '1');
  const version = new URL(request.url).searchParams.get('v');
  if (version != null) target.searchParams.set('v', version);
  return new Request(target, { headers: request.headers });
}

async function routeSocket(request: Request, env: Env, url: URL): Promise<Response> {
  const requested = url.searchParams.get('room');
  if (requested != null) {
    const code = Number(requested);
    if (!isRelayCode(code)) return new Response('Invalid room code', { status: 400 });
    return roomStub(env, code).fetch(forward(request, code, false));
  }

  // Hosting: find a free code. Each probe asks the room's own object to
  // reserve it, so two hosts can never be given the same code.
  for (let i = 0; i < ALLOCATION_ATTEMPTS; i++) {
    const code = RELAY_ROOM_MIN + Math.floor(Math.random() * (RELAY_ROOM_MAX - RELAY_ROOM_MIN + 1));
    const response = await roomStub(env, code).fetch(forward(request, code, true));
    if (response.status !== 409) return response;
  }
  return new Response('Relay is full, try again shortly', { status: 503 });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      if (env.CONNECT_LIMITER) {
        const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
        const { success } = await env.CONNECT_LIMITER.limit({ key: ip });
        if (!success) return new Response('Too many connections, try again shortly', { status: 429 });
      }
      return routeSocket(request, env, url);
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'je-trivia-relay', version: env.GIT_SHA ?? 'dev' });
    }

    const match = url.pathname.match(/^\/game-info\/(\d+)$/);
    if (match && Number(match[1]) === 0) return json(starterGameInfo());
    if (match) return json(null, 404);

    // Everything else is the web client (hashed bundles under /_expo and
    // /assets skip the Worker entirely, see run_worker_first).
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

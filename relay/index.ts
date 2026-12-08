import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import type { CategoryData, GameData, GameIndex, GameInfo } from '../src/data/gameLoader.js';
import { STARTER_GAME } from '../src/data/starterGame.js';
import { RoomCore, starterGameInfo } from './cloudflare/roomCore.js';

// Clients route codes by range (src/session/roomCodes.ts).
const RELAY_ROOM_MIN = 500;
const RELAY_ROOM_MAX = 999;
const ALLOCATION_ATTEMPTS = 25;
const DEFAULT_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

const DATA_DIR = path.resolve('data/seasons');
let _gameIndex: GameIndex | null = null;
const _seasonCache = new Map<string, GameData[]>();

export type { CategoryData };

export interface FullGameData extends GameData {
  season: number | null;
}

function getGameIndex(): GameIndex {
  if (!_gameIndex) {
    _gameIndex = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'index.json'), 'utf8')) as GameIndex;
  }
  return _gameIndex;
}

function getRawGame(gameNumber: number): GameData | null {
  try {
    const index = getGameIndex();
    const season = index.seasons.find(s => gameNumber >= s.startGame && gameNumber <= s.endGame);
    if (!season) return null;

    if (!_seasonCache.has(season.file)) {
      _seasonCache.set(season.file, JSON.parse(fs.readFileSync(path.join(DATA_DIR, season.file), 'utf8')) as GameData[]);
    }

    return _seasonCache.get(season.file)!.find(g => g.gameNumber === gameNumber) ?? null;
  } catch {
    return null;
  }
}

function starterFullGame(): FullGameData {
  return {
    gameNumber: STARTER_GAME.gameNumber,
    airDate: STARTER_GAME.airDate,
    season: null,
    round1: STARTER_GAME.round1,
    round2: STARTER_GAME.round2,
    ...(STARTER_GAME.final ? { final: STARTER_GAME.final } : {}),
  };
}

function seasonNumberFor(gameNumber: number): number | null {
  try {
    const index = getGameIndex();
    const season = index.seasons.find(s => gameNumber >= s.startGame && gameNumber <= s.endGame);
    if (!season) return null;
    const year = parseInt(season.file.replace('season-', '').replace('.json', ''), 10);
    return Number.isFinite(year) ? year - 1983 : null;
  } catch {
    return null;
  }
}

export function lookupGame(gameNumber: number): GameInfo | null {
  const toInfo = (c: CategoryData) => ({ name: c.name, clueCount: c.clues.length });
  if (gameNumber === 0) return starterGameInfo();

  const game = getRawGame(gameNumber);
  if (!game) return null;

  return {
    airDate: game.airDate,
    season: seasonNumberFor(gameNumber),
    round1: game.round1.map(toInfo),
    round2: game.round2.map(toInfo),
  };
}

function lookupFullGame(gameNumber: number): FullGameData | null {
  if (gameNumber === 0) return starterFullGame();

  const game = getRawGame(gameNumber);
  if (!game) return null;

  return {
    gameNumber: game.gameNumber,
    airDate: game.airDate,
    season: seasonNumberFor(gameNumber),
    round1: game.round1,
    round2: game.round2,
    ...(game.final ? { final: game.final } : {}),
  };
}

export interface RelayServerOptions {
  port?: number;
  emptyRoomGraceMs?: number;
  maxPayloadBytes?: number;
  allowSolo?: boolean;
  quiet?: boolean;
}

export interface RelayServerHandle {
  readonly port: number;
  readonly httpServer: http.Server;
  readonly wss: WebSocketServer;
  readonly roomCount: () => number;
  close: () => Promise<void>;
}

const DEV_FALLBACK_PORTS = [8787, 8788, 8789, 0];

function isRelayCode(code: number): boolean {
  return Number.isInteger(code) && code >= RELAY_ROOM_MIN && code <= RELAY_ROOM_MAX;
}

/**
 * Local relay for development and tests: the same RoomCore as the Cloudflare
 * Worker, one per room code, plus boards from season files on disk.
 */
export function createRelayServer(options: RelayServerOptions = {}): Promise<RelayServerHandle> {
  const maxPayload = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const allowSolo = options.allowSolo ?? Boolean(process.env.RELAY_ALLOW_SOLO);
  const fastForward = process.env.FAST_FORWARD === '1' || process.env.FAST_FORWARD === 'true';
  const log = options.quiet ? () => {} : (...args: unknown[]) => console.log(...args);

  const cores = new Map<number, RoomCore>();

  function coreFor(code: number): RoomCore {
    const existing = cores.get(code);
    if (existing) return existing;
    const core = new RoomCore({
      code,
      allowSolo,
      fastForward,
      lookupGame: lookupFullGame,
      ...(options.emptyRoomGraceMs !== undefined ? { emptyRoomGraceMs: options.emptyRoomGraceMs } : {}),
      maxMessageChars: maxPayload,
      onClosed: () => {
        if (cores.get(code) === core) cores.delete(code);
        log(`  Room ${code} closed`);
      },
    });
    cores.set(code, core);
    return core;
  }

  function allocate(): RoomCore | null {
    for (let i = 0; i < ALLOCATION_ATTEMPTS; i++) {
      const core = coreFor(RELAY_ROOM_MIN + Math.floor(Math.random() * (RELAY_ROOM_MAX - RELAY_ROOM_MIN + 1)));
      if (core.claim()) return core;
    }
    for (let code = RELAY_ROOM_MIN; code <= RELAY_ROOM_MAX; code++) {
      const core = coreFor(code);
      if (core.claim()) return core;
    }
    return null;
  }

  const envPort = process.env.PORT != null && process.env.PORT !== ''
    ? Number(process.env.PORT)
    : null;
  const portsToTry = options.port !== undefined
    ? [options.port]
    : envPort != null && Number.isFinite(envPort)
      ? [envPort]
      : DEV_FALLBACK_PORTS;

  return new Promise<RelayServerHandle>((resolve, reject) => {
    const listenAt = (portIndex: number): void => {
      const port = portsToTry[portIndex]!;

      const httpServer = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET');

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        const reqPath = req.url?.split('?')[0];
        if (reqPath === '/health' || reqPath === '/') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, service: 'je-trivia-relay', version: 'dev' }));
          return;
        }

        const match = reqPath?.match(/^\/game-info\/(\d+)$/);
        if (match?.[1]) {
          const info = lookupGame(parseInt(match[1], 10));
          res.writeHead(info ? 200 : 404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(info));
          return;
        }

        res.writeHead(404);
        res.end();
      });

      const wss = new WebSocketServer({ server: httpServer, maxPayload });

      // ws re-emits server errors (e.g. EADDRINUSE) on the WebSocketServer;
      // without a listener that throws and kills the process before the
      // httpServer 'error' handler below can fall through to the next port.
      wss.on('error', () => {});

      httpServer.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && portIndex < portsToTry.length - 1) {
          log(`Port ${port} in use, trying next...`);
          httpServer.close();
          listenAt(portIndex + 1);
        } else {
          reject(err);
        }
      });

      wss.on('connection', (ws, req) => {
        const url = new URL(req.url ?? '/', 'http://relay.local');
        const requested = url.searchParams.get('room');
        let core: RoomCore | null;
        if (requested != null) {
          const code = Number(requested);
          core = isRelayCode(code) ? coreFor(code) : null;
        } else {
          core = allocate();
        }
        if (!core) {
          ws.close(1013, requested != null ? 'Invalid room code' : 'Relay is full');
          return;
        }

        const peerId = core.connect(ws, url.searchParams.get('v'));
        if (peerId == null) return;
        const room = core;
        log(`+ ${peerId} connected to room ${room.code}`);
        ws.on('message', (raw) => room.message(peerId, String(raw)));
        ws.on('close', () => {
          log(`- ${peerId} left room ${room.code}`);
          room.disconnect(peerId);
        });
        ws.on('error', (err) => log(`! ${peerId} socket error: ${err.message}`));
      });

      httpServer.listen(port, () => {
        const addr = httpServer.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        log(`Relay listening on ws://localhost:${actualPort}`);

        const close = (): Promise<void> =>
          new Promise<void>((resolveClose) => {
            for (const core of [...cores.values()]) core.dispose();
            cores.clear();
            for (const client of wss.clients) client.terminate();
            wss.close(() => {
              httpServer.close(() => resolveClose());
            });
          });

        resolve({
          port: actualPort,
          httpServer,
          wss,
          roomCount: () => [...cores.values()].filter(core => core.hasRoom).length,
          close,
        });
      });
    };

    listenAt(0);
  });
}

const isEntrypoint =
  process.argv[1] != null &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  void createRelayServer().then((relay) => {
    const shutdown = () => {
      void relay.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from '../src/engine/server.js';
import { createInitialState } from '../src/engine/reducer.js';
import { buildServerOptions, validateResumeState } from '../src/engine/gameSetup.js';
import type { GameState } from '../src/engine/types.js';
import type { CategoryData, GameData, GameIndex, GameInfo } from '../src/data/gameLoader.js';
import { STARTER_GAME } from '../src/data/starterGame.js';
import { Room, RoomServerTransport } from './room.js';

/** How long an in-progress room survives with zero players connected. */
const DEFAULT_EMPTY_ROOM_GRACE_MS = 5 * 60 * 1000;
/** Cap incoming WebSocket frames so oversized payloads cannot OOM a 256 MB VM. */
const DEFAULT_MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

// --- Game data lookup (runs server-side, loads optional local files on demand) ---
// Hosted deployments (Fly.io) ship without data/seasons and serve Game 0
// (STARTER_GAME) or a client-supplied board. Local dev (`npm run solo`) may
// optionally supply converted season JSONs under data/seasons/.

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

function isValidBoard(value: unknown): value is FullGameData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<FullGameData>;
  return Array.isArray(candidate.round1) && candidate.round1.length > 0 && Array.isArray(candidate.round2);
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
  if (gameNumber === 0) {
    return {
      airDate: STARTER_GAME.airDate,
      season: null,
      round1: STARTER_GAME.round1.map(toInfo),
      round2: STARTER_GAME.round2.map(toInfo),
    };
  }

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

// --- Relay server ---

export interface RelayServerOptions {
  /** Specific port to bind (0 for ephemeral). Omit to honor PORT env or fall back across dev ports. */
  port?: number;
  /** Override how long empty in-progress rooms survive before dissolving. */
  emptyRoomGraceMs?: number;
  /** Override maximum incoming WebSocket message size in bytes (defaults to 2 MiB). */
  maxPayloadBytes?: number;
  /** Allow 1-player starts (defaults to !!process.env.RELAY_ALLOW_SOLO). */
  allowSolo?: boolean;
  /** Suppress console logs (useful in unit tests). */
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

function relaySend(ws: WebSocket, msg: object): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

export function createRelayServer(options: RelayServerOptions = {}): Promise<RelayServerHandle> {
  const emptyRoomGraceMs = options.emptyRoomGraceMs ?? DEFAULT_EMPTY_ROOM_GRACE_MS;
  const maxPayload = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const allowSolo = options.allowSolo ?? Boolean(process.env.RELAY_ALLOW_SOLO);
  const log = options.quiet ? () => {} : (...args: unknown[]) => console.log(...args);

  const rooms = new Map<number, Room>();
  const peerToRoom = new Map<string, number>();
  const peerToWs = new Map<string, WebSocket>();

  function generateRoomCode(): number | null {
    // 5xx–9xx identifies relay/WebSocket rooms. 1xx–4xx is reserved for
    // local rooms hosted directly by an Apple device.
    for (let i = 0; i < 100; i++) {
      const code = 500 + Math.floor(Math.random() * 500);
      if (!rooms.has(code)) return code;
    }
    for (let code = 500; code <= 999; code++) {
      if (!rooms.has(code)) return code;
    }
    return null;
  }

  function broadcastLobbyUpdate(room: Room): void {
    const players = room.players.map(p => ({
      peerId: p.peerId,
      name: p.name,
      isHost: p.peerId === room.hostPeerId,
    }));
    for (const p of room.players) {
      relaySend(p.ws, { type: 'lobby-update', players });
    }
  }

  function dissolveRoom(roomCode: number, room: Room): void {
    if (room.emptyTimer) {
      clearTimeout(room.emptyTimer);
      room.emptyTimer = null;
    }
    room.gameServer?.stop();
    room.serverTransport?.stop();
    rooms.delete(roomCode);
  }

  function removeFromRoom(peerId: string): void {
    const roomCode = peerToRoom.get(peerId);
    if (roomCode == null) return;

    const room = rooms.get(roomCode);
    peerToRoom.delete(peerId);
    if (!room) return;

    room.players = room.players.filter(p => p.peerId !== peerId);

    if (room.phase === 'playing') {
      room.serverTransport?.notifyDisconnect(peerId);
      for (const p of room.players) {
        relaySend(p.ws, { type: 'peer-disconnected', peerId });
      }
      if (room.players.length === 0) {
        // Don't dissolve immediately — both phones may have dropped at once
        // (locked screens on a train). Hold the room so they can rejoin.
        if (room.emptyTimer) clearTimeout(room.emptyTimer);
        room.emptyTimer = setTimeout(() => {
          if (room.players.length > 0) return;
          dissolveRoom(roomCode, room);
          log(`  Room ${roomCode} dissolved (empty past grace period)`);
        }, emptyRoomGraceMs);
        log(`  Room ${roomCode} empty — holding for ${emptyRoomGraceMs / 1000}s`);
      }
    } else if (peerId === room.hostPeerId) {
      for (const p of room.players) {
        relaySend(p.ws, { type: 'room-error', message: 'Host left the room' });
        peerToRoom.delete(p.peerId);
      }
      dissolveRoom(roomCode, room);
      log(`  Room ${roomCode} dissolved (host left)`);
    } else {
      broadcastLobbyUpdate(room);
    }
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
          res.end(JSON.stringify({ ok: true, service: 'je-trivia-relay', rooms: rooms.size }));
          return;
        }

        const match = reqPath?.match(/^\/game-info\/(\d+)$/);
        if (match?.[1]) {
          const gameNumber = parseInt(match[1], 10);
          const info = lookupGame(gameNumber);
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

      // Heartbeat: proxies in front of a hosted relay (e.g. Fly.io) drop
      // WebSocket connections that go quiet, which kicks players sitting in
      // the lobby or thinking about a clue. Protocol-level pings keep traffic
      // flowing in both directions — browsers reply with pongs automatically.
      const heartbeat = setInterval(() => {
        for (const client of wss.clients) {
          if (client.readyState === WebSocket.OPEN) client.ping();
        }
      }, 30_000);
      heartbeat.unref?.();
      wss.on('close', () => clearInterval(heartbeat));

      httpServer.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && portIndex < portsToTry.length - 1) {
          log(`Port ${port} in use, trying next...`);
          httpServer.close();
          listenAt(portIndex + 1);
        } else {
          reject(err);
        }
      });

      let nextId = 1;

      wss.on('connection', (ws) => {
        const peerId = `peer-${nextId++}`;
        peerToWs.set(peerId, ws);

        log(`+ ${peerId} connected`);
        relaySend(ws, { type: 'welcome', peerId });

        ws.on('error', (err) => {
          log(`! ${peerId} socket error: ${err.message}`);
        });

        ws.on('message', (raw) => {
          let msg: Record<string, unknown>;
          try { msg = JSON.parse(String(raw)) as Record<string, unknown>; } catch { return; }

          switch (msg.type) {
            case 'create-room': {
              // One room per socket: leave any prior room before allocating a new one.
              if (peerToRoom.has(peerId)) removeFromRoom(peerId);
              // Honor a requested room code when it's free (dev shortcut so a
              // fixed EXPO_PUBLIC_ROOM is reproducible); otherwise allocate one.
              const requested = msg.roomCode != null ? Number(msg.roomCode) : null;
              const code = requested != null && requested >= 500 && requested <= 999 && !rooms.has(requested)
                ? requested
                : generateRoomCode();
              if (code == null) {
                relaySend(ws, { type: 'room-error', message: 'Relay is full — try again shortly' });
                return;
              }
              const room: Room = {
                code,
                hostPeerId: peerId,
                players: [{ peerId, name: String(msg.playerName ?? 'Host'), ws }],
                phase: 'lobby',
              };
              rooms.set(code, room);
              peerToRoom.set(peerId, code);
              log(`  Room ${code} created by ${peerId}`);
              relaySend(ws, { type: 'room-created', roomCode: code });
              broadcastLobbyUpdate(room);
              break;
            }

            case 'check-room': {
              const code = Number(msg.roomCode);
              const room = rooms.get(code);
              const joinable = !!room && room.players.length < 2;
              relaySend(ws, { type: 'room-check', roomCode: code, exists: joinable });
              break;
            }

            case 'join-room': {
              const code = Number(msg.roomCode);
              const existingCode = peerToRoom.get(peerId);
              if (existingCode != null && existingCode !== code) removeFromRoom(peerId);
              const room = rooms.get(code);
              if (!room) {
                relaySend(ws, { type: 'room-error', message: 'Room not found' });
                return;
              }
              if (room.players.some(p => p.peerId === peerId)) return;
              if (room.players.length >= 2) {
                relaySend(ws, { type: 'room-error', message: 'Room is full' });
                return;
              }
              room.players.push({ peerId, name: String(msg.playerName ?? 'Guest'), ws });
              peerToRoom.set(peerId, code);
              if (room.emptyTimer) {
                clearTimeout(room.emptyTimer);
                room.emptyTimer = null;
              }
              log(`  ${peerId} joined room ${code}`);

              if (room.phase === 'playing') {
                // Rejoin a game in progress — skip lobby, go straight to game
                const playerName = String(msg.playerName ?? 'Guest');
                const serverPeerId = 'server';
                relaySend(ws, {
                  type: 'game-started',
                  serverPeerId,
                  board: room.gameData ?? null,
                  isResume: true,
                });
                room.serverTransport?.notifyConnect(peerId, playerName);
                for (const p of room.players) {
                  if (p.peerId !== peerId) {
                    relaySend(p.ws, { type: 'peer-connected', peerId });
                  }
                }
                if (room.players.length < 2) {
                  relaySend(ws, { type: 'peer-disconnected', peerId: 'other' });
                }
              } else {
                broadcastLobbyUpdate(room);
              }
              break;
            }

            case 'start-game': {
              const roomCode = peerToRoom.get(peerId);
              if (roomCode == null) return;
              const room = rooms.get(roomCode);
              if (!room || room.phase !== 'lobby') return;
              if (room.hostPeerId !== peerId) {
                relaySend(ws, { type: 'room-error', message: 'Only the host can start' });
                return;
              }
              const minPlayers = allowSolo ? 1 : 2;
              if (room.players.length < minPlayers) {
                relaySend(ws, { type: 'room-error', message: 'Need 2 players to start' });
                return;
              }

              const resume = msg.resume as { state?: GameState; board?: FullGameData | null } | undefined;
              const resumeState = resume ? validateResumeState(resume.state) : null;
              if (resume && !resumeState) {
                relaySend(ws, { type: 'room-error', message: 'Saved game data is invalid' });
                return;
              }

              const gameId = msg.gameId != null && msg.gameId !== '' ? Number(msg.gameId) : null;
              const providedBoard = isValidBoard(msg.board) ? msg.board : null;
              const gameData = resumeState
                ? (resume?.board ?? null)
                : providedBoard
                  ?? (gameId != null && Number.isFinite(gameId) ? lookupFullGame(gameId) : null)
                  ?? starterFullGame();
              const buzzerDelay = Number(msg.buzzerDelay);
              const serverOptions = buildServerOptions(
                gameData,
                resumeState,
                Number.isFinite(buzzerDelay) && buzzerDelay >= 0 ? buzzerDelay : undefined,
                msg.textToSpeechEnabled === true,
                typeof msg.buzzPenaltyEnabled === 'boolean' ? msg.buzzPenaltyEnabled : undefined,
              );

              room.phase = 'playing';
              room.gameData = gameData ?? null;
              const serverTransport = new RoomServerTransport(room);
              room.serverTransport = serverTransport;

              const playerNames = room.players.map(p => p.name);
              const isFastForward = process.env.FAST_FORWARD === '1' || process.env.FAST_FORWARD === 'true';

              if (isFastForward && !serverOptions.initialState) {
                const getClueIds = (cats: CategoryData[], offset: number) =>
                  cats.flatMap((c, col) => c.clues.map((cl, row) => offset + col * 5 + row));
                const allIds = gameData
                  ? [...getClueIds(gameData.round1, 0), ...getClueIds(gameData.round2, 30)]
                  : Array.from({ length: serverOptions.totalClues }, (_, i) => i);

                const init = createInitialState(playerNames, serverOptions.totalClues, gameData?.final ?? null);
                init.burnedClueIds = allIds.slice(0, -1);
                serverOptions.initialState = init;
              }

              room.gameServer = createServer(serverTransport, playerNames, {
                ...serverOptions,
                hostPeerId: room.hostPeerId,
              });

              const serverPeerId = 'server';
              log(`  Room ${roomCode} game ${resumeState ? 'resumed' : 'started'} (game #${gameId ?? 'demo'})`);

              for (const p of room.players) {
                relaySend(p.ws, {
                  type: 'game-started',
                  serverPeerId,
                  board: gameData ?? null,
                  isResume: !!resumeState,
                });
              }
              for (const p of room.players) {
                serverTransport.notifyConnect(p.peerId, p.name);
              }
              break;
            }

            case 'send': {
              const roomCode = peerToRoom.get(peerId);
              if (roomCode == null) return;
              const room = rooms.get(roomCode);
              if (!room) return;

              if (room.phase === 'lobby') {
                if (room.hostPeerId !== peerId || typeof msg.to !== 'string') return;
                const target = room.players.find(p => p.peerId === msg.to);
                if (!target || target.peerId === peerId) return;
                const payload = String(msg.payload ?? '');
                try {
                  if ((JSON.parse(payload) as { type?: string }).type !== 'LOBBY_KICK') return;
                } catch {
                  return;
                }
                relaySend(target.ws, { type: 'message', from: peerId, payload });
                removeFromRoom(target.peerId);
                return;
              }

              if (room.phase !== 'playing' || !room.serverTransport) return;

              if (msg.to === 'server') {
                room.serverTransport.deliverMessage(peerId, String(msg.payload));
              }
              break;
            }
          }
        });

        ws.on('close', () => {
          log(`- ${peerId} disconnected`);
          removeFromRoom(peerId);
          peerToWs.delete(peerId);
        });
      });

      httpServer.listen(port, () => {
        const addr = httpServer.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        log(`Relay listening on ws://localhost:${actualPort}`);

        const close = (): Promise<void> =>
          new Promise<void>((resolveClose) => {
            for (const [code, room] of [...rooms.entries()]) {
              dissolveRoom(code, room);
            }
            for (const client of wss.clients) {
              client.terminate();
            }
            wss.close(() => {
              httpServer.close(() => resolveClose());
            });
          });

        resolve({
          port: actualPort,
          httpServer,
          wss,
          roomCount: () => rooms.size,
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

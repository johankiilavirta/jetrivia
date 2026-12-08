import type { GameServer } from '../src/engine/server.js';
import type { Transport } from '../src/engine/transport.js';

/** The slice of a WebSocket the room logic needs: satisfied by both `ws` and the Workers runtime. */
export interface RelaySocket {
  readonly readyState: number;
  send(data: string): void;
}

const SOCKET_OPEN = 1;

export interface RoomPlayer {
  peerId: string;
  name: string;
  ws: RelaySocket;
}

export interface Room {
  code: number;
  hostPeerId: string;
  players: RoomPlayer[];
  phase: 'lobby' | 'playing';
  serverTransport?: RoomServerTransport;
  gameServer?: GameServer;
  gameData?: object | null;
  emptyTimer?: ReturnType<typeof setTimeout> | null;
}

export class RoomServerTransport implements Transport {
  private connectCbs: ((peerId: string, playerName?: string) => void)[] = [];
  private disconnectCbs: ((peerId: string) => void)[] = [];
  private messageCbs: ((peerId: string, message: string) => void)[] = [];

  constructor(private room: Room) {}

  advertise(): void {}
  discover(): void {}
  stop(): void {}

  deliverMessage(peerId: string, payload: string): void {
    this.messageCbs.forEach(cb => cb(peerId, payload));
  }

  notifyConnect(peerId: string, playerName?: string): void {
    this.connectCbs.forEach(cb => cb(peerId, playerName));
  }

  notifyDisconnect(peerId: string): void {
    this.disconnectCbs.forEach(cb => cb(peerId));
  }

  send(peerId: string, message: string): void {
    const player = this.room.players.find(p => p.peerId === peerId);
    if (player && player.ws.readyState === SOCKET_OPEN) {
      player.ws.send(JSON.stringify({ type: 'message', from: 'server', payload: message }));
    }
  }

  broadcast(message: string): void {
    for (const player of this.room.players) {
      this.send(player.peerId, message);
    }
  }

  onPeerConnected(cb: (peerId: string, playerName?: string) => void): void { this.connectCbs.push(cb); }
  onPeerDisconnected(cb: (peerId: string) => void): void { this.disconnectCbs.push(cb); }
  onMessage(cb: (peerId: string, message: string) => void): void { this.messageCbs.push(cb); }
}

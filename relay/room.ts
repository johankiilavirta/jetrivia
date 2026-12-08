import type { WebSocket } from 'ws';
import type { GameServer } from '../src/engine/server.js';
import type { Transport } from '../src/engine/transport.js';

export interface RoomPlayer {
  peerId: string;
  name: string;
  ws: WebSocket;
}

export interface Room {
  code: number;
  hostPeerId: string;
  players: RoomPlayer[];
  phase: 'lobby' | 'playing';
  serverTransport?: RoomServerTransport;
  gameServer?: GameServer;
  gameData?: object | null;
  emptyTimer?: NodeJS.Timeout | null;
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
    if (player && player.ws.readyState === 1 /* WebSocket.OPEN */) {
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

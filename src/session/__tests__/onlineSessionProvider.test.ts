import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OnlineSessionProvider } from '../onlineSessionProvider';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor(_url: string) {
    MockWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }
}

describe('OnlineSessionProvider', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    MockWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: typeof MockWebSocket }).WebSocket = MockWebSocket;
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWebSocket;
  });

  it('sends create-room, join-room, and start-game control messages and forwards control responses', async () => {
    const provider = new OnlineSessionProvider('wss://relay.example.com');
    const ws = MockWebSocket.instances[0]!;
    expect(provider.mode).toBe('online');

    const controls: unknown[] = [];
    provider.onControlMessage(msg => controls.push(msg));

    ws.onmessage?.({ data: JSON.stringify({ type: 'welcome', peerId: 'peer-1' }) });
    await expect(provider.ready).resolves.toBe('peer-1');

    provider.createRoom('Alice');
    provider.createRoom('Alice', 612);
    provider.joinRoom(612, 'Bob');
    provider.startGame({ gameId: 0, buzzPenaltyEnabled: true });

    expect(ws.sent.map(s => JSON.parse(s))).toEqual([
      { type: 'create-room', playerName: 'Alice' },
      { type: 'create-room', playerName: 'Alice', roomCode: 612 },
      { type: 'join-room', roomCode: 612, playerName: 'Bob' },
      { type: 'start-game', gameId: 0, buzzPenaltyEnabled: true },
    ]);

    ws.onmessage?.({ data: JSON.stringify({ type: 'room-created', roomCode: 612 }) });
    expect(controls).toEqual([{ type: 'room-created', roomCode: 612 }]);

    provider.stop();
    expect(provider.isClosed).toBe(true);
  });
});

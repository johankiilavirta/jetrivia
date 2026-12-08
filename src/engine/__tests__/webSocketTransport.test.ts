import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketTransport } from '../webSocketTransport.js';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.OPEN;
  sent: string[] = [];
  closeCalls = 0;

  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = MockWebSocket.CLOSED;
  }

  receive(payload: object): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe('WebSocketTransport', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    MockWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: typeof MockWebSocket }).WebSocket = MockWebSocket;
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWebSocket;
  });

  it('resolves ready on welcome, replays existingPeers, and routes relay vs game messages', async () => {
    const transport = new WebSocketTransport('wss://relay.example.com');
    const ws = MockWebSocket.instances[0]!;
    expect(ws.url).toBe('wss://relay.example.com');

    const connected: string[] = [];
    const disconnected: string[] = [];
    const messages: Array<[string, string]> = [];
    const raw: Record<string, unknown>[] = [];

    transport.onPeerConnected(id => connected.push(id));
    transport.onPeerDisconnected(id => disconnected.push(id));
    transport.onMessage((from, msg) => messages.push([from, msg]));
    transport.onRawMessage(msg => raw.push(msg));

    ws.receive({ type: 'welcome', peerId: 'peer-7', existingPeers: ['peer-1'] });
    await expect(transport.ready).resolves.toBe('peer-7');
    expect(connected).toEqual(['peer-1']);

    ws.receive({ type: 'peer-connected', peerId: 'peer-2' });
    ws.receive({ type: 'peer-disconnected', peerId: 'peer-1' });
    ws.receive({ type: 'message', from: 'server', payload: '{"type":"STATE_UPDATE"}' });
    ws.receive({ type: 'room-created', roomCode: 612 });

    expect(connected).toEqual(['peer-1', 'peer-2']);
    expect(disconnected).toEqual(['peer-1']);
    expect(messages).toEqual([['server', '{"type":"STATE_UPDATE"}']]);
    expect(raw).toEqual([{ type: 'room-created', roomCode: 612 }]);

    transport.send('server', 'hello');
    transport.broadcast('all');
    transport.sendRaw({ type: 'join-room', roomCode: 612 });

    expect(ws.sent.map(s => JSON.parse(s))).toEqual([
      { type: 'send', to: 'server', payload: 'hello' },
      { type: 'send', to: '*', payload: 'all' },
      { type: 'join-room', roomCode: 612 },
    ]);
  });

  it('reports abnormal close once as both error and server disconnect, and ignores clean 1000 close', () => {
    const transport = new WebSocketTransport('wss://relay.example.com');
    const ws = MockWebSocket.instances[0]!;
    const errors: string[] = [];
    const disconnects: string[] = [];

    transport.onError(err => errors.push(err));
    transport.onPeerDisconnected(id => disconnects.push(id));

    expect(transport.isClosed).toBe(false);
    ws.onclose?.({ code: 1000 });
    expect(errors).toEqual([]);
    expect(disconnects).toEqual([]);

    ws.onclose?.({ code: 1006 });
    ws.onclose?.({ code: 1006 }); // deduplicated
    expect(errors).toEqual(['Connection to relay lost']);
    expect(disconnects).toEqual(['server']);
    expect(transport.isClosed).toBe(true);
  });

  it('surfaces socket errors and closes cleanly on stop()', () => {
    const transport = new WebSocketTransport('wss://relay.example.com');
    const ws = MockWebSocket.instances[0]!;
    const errors: string[] = [];
    transport.onError(err => errors.push(err));

    ws.onerror?.();
    expect(errors).toEqual(['Could not connect to relay']);

    transport.stop();
    expect(ws.closeCalls).toBe(1);
    expect(transport.isClosed).toBe(true);
  });
});

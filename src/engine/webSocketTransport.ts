import type { Transport } from './transport.js';

interface RelayMessage {
  type: string;
  peerId?: string;
  existingPeers?: string[];
  from?: string;
  payload?: string;
  [key: string]: unknown;
}

export class WebSocketTransport implements Transport {
  private ws: WebSocket;
  private connectCbs: ((peerId: string, playerName?: string) => void)[] = [];
  private disconnectCbs: ((peerId: string) => void)[] = [];
  private messageCbs: ((peerId: string, message: string) => void)[] = [];
  private rawMessageCbs: ((msg: Record<string, unknown>) => void)[] = [];
  private errorCbs: ((err: string) => void)[] = [];
  private connectionLost = false;

  readonly ready: Promise<string>;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onerror = () => {
      this.errorCbs.forEach(cb => cb('Could not connect to relay'));
    };
    this.ws.onclose = (event) => {
      if (event.code !== 1000) {
        this.reportConnectionLost();
      }
    };
    this.ready = new Promise(resolve => {
      this.ws.onmessage = (event: MessageEvent) => {
        const msg: RelayMessage = JSON.parse(String(event.data));
        switch (msg.type) {
          case 'welcome':
            resolve(msg.peerId!);
            if (msg.existingPeers) {
              for (const id of msg.existingPeers) {
                this.connectCbs.forEach(cb => cb(id));
              }
            }
            break;
          case 'peer-connected':
            this.connectCbs.forEach(cb => cb(msg.peerId!));
            break;
          case 'peer-disconnected':
            this.disconnectCbs.forEach(cb => cb(msg.peerId!));
            break;
          case 'message':
            this.messageCbs.forEach(cb => cb(msg.from!, msg.payload!));
            break;
          default:
            this.rawMessageCbs.forEach(cb => cb(msg as Record<string, unknown>));
            break;
        }
      };
    });
  }

  advertise(): void {}
  discover(): void {}
  stop(): void {
    this.ws.close();
  }

  private reportConnectionLost(): void {
    if (this.connectionLost) return;
    this.connectionLost = true;
    this.errorCbs.forEach(cb => cb('Connection to relay lost'));
    // There is only one remote peer from the game client's perspective.
    // Surface the close as a peer disconnect too, so the game never keeps
    // presenting a stale board as live.
    this.disconnectCbs.forEach(cb => cb('server'));
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close();
  }

  get isClosed(): boolean {
    return this.ws.readyState === WebSocket.CLOSING || this.ws.readyState === WebSocket.CLOSED;
  }

  send(peerId: string, message: string): void {
    this.ws.send(JSON.stringify({ type: 'send', to: peerId, payload: message }));
  }

  broadcast(message: string): void {
    this.ws.send(JSON.stringify({ type: 'send', to: '*', payload: message }));
  }

  sendRaw(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  onRawMessage(cb: (msg: Record<string, unknown>) => void): void {
    this.rawMessageCbs.push(cb);
  }

  onPeerConnected(cb: (peerId: string, playerName?: string) => void): void {
    this.connectCbs.push(cb);
  }

  onPeerDisconnected(cb: (peerId: string) => void): void {
    this.disconnectCbs.push(cb);
  }

  onMessage(cb: (peerId: string, message: string) => void): void {
    this.messageCbs.push(cb);
  }

  onError(cb: (err: string) => void): void {
    this.errorCbs.push(cb);
  }
}

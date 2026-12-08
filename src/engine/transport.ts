export interface Transport {
  advertise(displayName: string): void;
  discover(): void;
  stop(): void;
  send(peerId: string, message: string): void;
  broadcast(message: string): void;

  onPeerConnected(cb: (peerId: string, playerName?: string) => void): void;
  onPeerDisconnected(cb: (peerId: string) => void): void;
  onMessage(cb: (peerId: string, message: string) => void): void;
}

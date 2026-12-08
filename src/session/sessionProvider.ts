import type { Transport } from '../engine/transport';
import type { SessionAuthority } from './sessionAuthority';

export type SessionControlMessage = Record<string, unknown> & { type: string };
export type SessionMode = 'bluetooth' | 'nearby' | 'online';

export interface StartGameOptions {
  gameId?: number;
  buzzerDelay?: number;
  textToSpeechEnabled?: boolean;
  buzzPenaltyEnabled?: boolean;
  resume?: object;
}

export interface SessionProvider extends Transport {
  readonly mode: SessionMode;
  readonly ready: Promise<string>;
  readonly isClosed: boolean;

  createRoom(playerName: string, requestedRoomCode?: number, authority?: SessionAuthority, options?: { candidate?: boolean }): void;
  joinRoom(roomCode: number, playerName: string, authority?: SessionAuthority): void;
  startGame(options?: StartGameOptions): void;
  kickRemotePlayer?(): void;
  stop(): void;

  onControlMessage(cb: (message: SessionControlMessage) => void): void;
  onError(cb: (message: string) => void): void;
}

export function canAutoRejoinAfterPeerDisconnect(session: { isHost: boolean; mode: SessionMode }): boolean {
  return !session.isHost && (session.mode === 'nearby' || session.mode === 'bluetooth');
}

export function isLocalSessionMode(mode: SessionMode): boolean {
  return mode === 'nearby' || mode === 'bluetooth';
}

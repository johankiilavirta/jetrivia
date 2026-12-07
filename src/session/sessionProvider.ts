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

/**
 * Room/lobby lifecycle plus the gameplay message transport it produces.
 * Nearby and online implementations expose this same boundary to the app.
 */
export interface SessionProvider extends Transport {
  readonly mode: SessionMode;
  readonly ready: Promise<string>;
  readonly isClosed: boolean;

  createRoom(playerName: string, requestedRoomCode?: number, authority?: SessionAuthority, options?: { candidate?: boolean }): void;
  joinRoom(roomCode: number, playerName: string, authority?: SessionAuthority): void;
  startGame(options?: StartGameOptions): void;
  /** Remove the other player while keeping the host's game/server alive. */
  kickRemotePlayer?(): void;
  stop(): void;

  onControlMessage(cb: (message: SessionControlMessage) => void): void;
  onError(cb: (message: string) => void): void;
}

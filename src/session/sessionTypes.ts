/**
 * Public types of the session layer: what `SessionController` takes, what
 * it publishes as state, and the events it emits.
 */

import type { GameState } from '../engine/types';
import type { GameData } from '../data/gameLoader';
import type { MatchResult } from './matchHistory';
import type { SessionPersistenceStore } from './matchRecorder';
import type { SessionAuthority } from './sessionAuthority';
import type { SessionMode, SessionProvider } from './sessionProvider';
import type { SavedSession, SavedSnapshot } from './sessionStore';
import type { SessionTimings } from './timings';

export type LocalRecoveryState = 'none' | 'reconnecting' | 'promoting';
export type PeerConnectionStatus = 'connected' | 'remote-disconnected' | 'local-disconnected';

export interface SessionLobbyPlayer {
  peerId: string;
  name: string;
  isHost: boolean;
}

export interface SessionGameSnapshot {
  state: GameState;
  playerId: string | null;
  canUndo?: boolean;
  canRedo?: boolean;
  buzzWindowReceivedAt?: number | null;
}

export type SessionScreen =
  | { type: 'menu' }
  | { type: 'join' }
  | { type: 'lobby'; roomCode: number; isHost: boolean }
  | { type: 'reconnecting'; roomCode: number }
  | { type: 'game'; serverPeerId: string; roomCode: number; isResume?: boolean }
  | { type: 'history' };

export interface SessionControllerDeps {
  createProvider: (mode: SessionMode, role: 'host' | 'guest', relayUrl: string) => SessionProvider;
  buildRelayWsUrl: (host: string, port: string) => string;
  connectionTimeoutMessage: (mode: SessionMode) => string;
  persistence: SessionPersistenceStore;
  timings?: Partial<SessionTimings>;
  now?: () => number;
  onWarn?: (message: string) => void;
}

export interface SessionConnectOptions {
  mode: SessionMode;
  playerName: string;
  relayHost: string;
  relayPort: string;
  textToSpeechEnabled?: boolean;
  resume?: SavedSnapshot;
  requestedRoomCode?: number;
  autoStart?: boolean;
  authority?: SessionAuthority;
  candidate?: boolean;
  keepGameMounted?: boolean;
  timeoutMs?: number;
  isCancelled?: () => boolean;
}

export interface SessionReconnectOptions {
  keepGameMounted?: boolean;
  promoteDelayMs?: number;
  textToSpeechEnabled?: boolean;
}

export interface SessionStartGameOptions {
  gameId?: number | null;
  buzzerDelay?: number | undefined;
  textToSpeechEnabled: boolean;
  buzzPenaltyEnabled: boolean;
}

export interface SessionControllerState {
  screen: SessionScreen;
  transport: SessionProvider | null;
  myPeerId: string | null;
  session: SavedSession | null;
  pendingResumeBoard: GameData | null;
  boardData: GameData | null;
  gameSnapshot: SessionGameSnapshot | null;
  lobbyPlayers: SessionLobbyPlayer[];
  lobbyError: string | null;
  joinError: string | null;
  joinSearching: boolean;
  localRecovery: LocalRecoveryState;
  peerConnectionStatus: PeerConnectionStatus;
  lobbyFadingOut: boolean;
  pendingGameScreen: Extract<SessionScreen, { type: 'game' }> | null;
  resumeAvailable: boolean;
}

export type SessionControllerEvent =
  | { type: 'state-changed'; state: SessionControllerState }
  | { type: 'join-lobby-ready'; roomCode: number }
  | { type: 'room-created'; roomCode: number; keepGameMounted: boolean }
  | { type: 'connect-failed'; action: 'create' | 'join'; message: string }
  | { type: 'leave-requested' }
  | { type: 'matches-updated'; matches: MatchResult[] };

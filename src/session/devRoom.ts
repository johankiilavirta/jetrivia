/**
 * Development shortcut (EXPO_PUBLIC_ROOM, used by `npm run solo` and
 * scripts/test-ios.ts): join a fixed online room, create it at that code if
 * it doesn't exist yet, and start the game once enough players are in and
 * this device is the host. Never persisted.
 */

import { createClient } from '../engine/client';
import type { GameData } from '../data/gameLoader';
import type { SessionProvider } from './sessionProvider';
import type { SessionLobbyPlayer } from './sessionTypes';

export interface SessionDevRoomOptions {
  roomCode: number;
  playerName: string;
  relayHost: string;
  relayPort: string;
  devPlayers: number;
  devGame: number | null;
  textToSpeechEnabled: boolean;
  buzzPenaltyEnabled: boolean;
}

/** The slice of `SessionController` the dev room may touch. */
export interface DevRoomHost {
  /** False once a newer attempt or `dispose()` superseded this one. */
  isCurrent: () => boolean;
  myPeerId: () => string | null;
  setMyPeerId: (peerId: string) => void;
  showLobby: (isHost: boolean) => void;
  setLobbyPlayers: (players: SessionLobbyPlayer[]) => void;
  setLobbyError: (message: string) => void;
  handleStateUpdate: NonNullable<Parameters<typeof createClient>[1]>;
  enterGame: (serverPeerId: string, board: GameData | null) => void;
}

export function runDevRoom(
  transport: SessionProvider,
  options: SessionDevRoomOptions,
  host: DevRoomHost,
): void {
  transport.onControlMessage((msg) => {
    if (!host.isCurrent()) return;
    switch (msg.type) {
      case 'room-created':
        host.showLobby(true);
        break;
      case 'lobby-update': {
        const players = msg.players as SessionLobbyPlayer[];
        host.setLobbyPlayers(players);
        const me = players.find(p => p.peerId === host.myPeerId());
        if (players.length >= options.devPlayers && me?.isHost) {
          transport.startGame({
            ...(options.devGame != null ? { gameId: options.devGame } : {}),
            textToSpeechEnabled: options.textToSpeechEnabled,
            buzzPenaltyEnabled: options.buzzPenaltyEnabled,
          });
        }
        break;
      }
      case 'game-started':
        createClient(transport, (state, pid, cu, cr, buzzWindowReceivedAt) => {
          if (!host.isCurrent()) return;
          host.handleStateUpdate(state, pid, cu, cr, buzzWindowReceivedAt);
        });
        host.enterGame(msg.serverPeerId as string, (msg.board as GameData) ?? null);
        break;
      case 'room-error':
        if (msg.message === 'Room not found') {
          // Recreate the room at the same fixed code so a second tab
          // (EXPO_PUBLIC_PLAYERS=2) can deterministically join it.
          transport.createRoom(options.playerName, options.roomCode);
        } else {
          host.setLobbyError(msg.message as string);
        }
        break;
    }
  });

  void transport.ready.then((peerId) => {
    if (!host.isCurrent()) {
      transport.stop();
      return;
    }
    host.setMyPeerId(peerId);
    transport.joinRoom(options.roomCode, options.playerName);
    host.showLobby(false);
  });
}

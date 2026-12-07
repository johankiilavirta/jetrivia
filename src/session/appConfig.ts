/**
 * Build-time and runtime configuration for the app shell: EXPO_PUBLIC_* /
 * expo-config `extra` flags, connection timing, and session-provider
 * construction.
 */

import Constants from 'expo-constants';
import { BluetoothSessionProvider } from './bluetoothSessionProvider';
import { NearbySessionProvider } from './nearbySessionProvider';
import { OnlineSessionProvider } from './onlineSessionProvider';
import { DEFAULT_RELAY_HOST } from './relayDefaults';
import type { SessionMode, SessionProvider } from './sessionProvider';

export {
  CONNECTION_TIMEOUT_MS,
  DEMOTION_PROMOTE_GRACE_MS,
  LOCAL_CONNECTION_TIMEOUT_MS,
  LOCAL_FAILOVER_PROMOTE_MS,
  RECONNECT_RETRY_MS,
  RETURNING_GUEST_PROMOTE_MS,
} from './timings';

export const MAX_PLAYER_NAME_LENGTH = 15;

export function parseBuzzerDelay(value: string): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

const extra = Constants.expoConfig?.extra as {
  network?: boolean;
  relayHost?: string;
  room?: string;
  players?: string;
  game?: string;
  uiLab?: boolean;
  uiLabScreen?: string;
  enableOnline?: boolean;
} | undefined;

// Read EXPO_PUBLIC_* directly: Expo inlines these into the (web) client
// bundle at build time, whereas Constants.expoConfig.extra only reliably
// carries them on native. Fall back to extra for native dev.
export const DEV_ROOM_RAW = process.env.EXPO_PUBLIC_ROOM ?? extra?.room;
export const DEV_PLAYERS_RAW = process.env.EXPO_PUBLIC_PLAYERS ?? extra?.players;
export const DEV_GAME_RAW = process.env.EXPO_PUBLIC_GAME ?? extra?.game;
export const UI_LAB = process.env.EXPO_PUBLIC_UI_LAB === 'true' || extra?.uiLab === true;
export const UI_LAB_SCREEN = process.env.EXPO_PUBLIC_UI_LAB_SCREEN ?? extra?.uiLabScreen;

export const DEV_ROOM = DEV_ROOM_RAW ? Number(DEV_ROOM_RAW) : null;
// Auto-start once this many players are in the room (default 1 = solo: drop
// straight into the game). Set EXPO_PUBLIC_PLAYERS=2 and open a second tab for
// a multiplayer dev session.
export const DEV_PLAYERS = DEV_PLAYERS_RAW ? Math.max(1, Number(DEV_PLAYERS_RAW)) : 1;
// Optional source game number to load for the dev session.
export const DEV_GAME = DEV_GAME_RAW ? Number(DEV_GAME_RAW) : null;
export const relayHostFromConfig = process.env.EXPO_PUBLIC_RELAY_HOST ?? extra?.relayHost ?? DEFAULT_RELAY_HOST;
export const ONLINE_PLAY_ENABLED =
  process.env.EXPO_PUBLIC_ENABLE_ONLINE === '1' ||
  extra?.enableOnline === true;

// Session/snapshot persistence and auto-rejoin are disabled in dev
// auto-start mode — the fixed DEV_ROOM flow owns the lifecycle there.
export const PERSISTENCE_ENABLED = DEV_ROOM == null;

export function randomPlayerName(): string {
  return `Player ${String(Math.floor(1000 + Math.random() * 9000))}`;
}

export function createSessionProvider(
  mode: SessionMode,
  role: 'host' | 'guest',
  relayUrl: string,
): SessionProvider {
  switch (mode) {
    case 'bluetooth':
      return new BluetoothSessionProvider(role);
    case 'nearby':
      return new NearbySessionProvider(role);
    case 'online':
      return new OnlineSessionProvider(relayUrl);
  }
}

export function connectionTimeoutMessage(mode: SessionMode): string {
  switch (mode) {
    case 'bluetooth':
      return 'Could not connect over Bluetooth';
    case 'nearby':
      return 'Could not connect nearby';
    case 'online':
      return 'Could not connect to relay';
  }
}

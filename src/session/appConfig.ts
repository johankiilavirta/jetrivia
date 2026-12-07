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

export const CONNECTION_TIMEOUT_MS = 7000;
export const MAX_PLAYER_NAME_LENGTH = 15;
/** Local (Bluetooth/nearby) join attempts fail fast: discovery + connect
 *  normally completes in 1-3s, so waiting the full online-relay timeout
 *  just slows down the rejoin retry loop. */
export const LOCAL_CONNECTION_TIMEOUT_MS = 3000;
export const RECONNECT_RETRY_MS = 3000;
/** How long a guest that lost its host retries reconnecting before
 *  promoting itself to host from the local snapshot. 0 = promote as soon
 *  as the heartbeat watchdog declares the host dead — safe because the
 *  promotion is a reversible CANDIDATE lease, not a committed takeover:
 *  the survivor re-hosts under the dead host's exact authority triple and
 *  only commits (epoch bump + fresh leaderId) once the provider's ~3s
 *  lease expires or a guest joins it. If the original committed host
 *  reappears within the lease, committed-beats-candidate demotes the
 *  stand-in and the original roles restore; anything the candidate did
 *  during the blip is discarded on resync. */
export const LOCAL_FAILOVER_PROMOTE_MS = 0;
/** A superseded host demoting itself joins the NEWER host, whose
 *  authority-hello it heard moments ago — so unlike a dead-host failover
 *  it must NOT promote instantly (that would steal hostship right back
 *  and epoch ping-pong forever). Give the join a real grace window; only
 *  if the newer host is truly gone does the demoted side take over. */
export const DEMOTION_PROMOTE_GRACE_MS = 6000;
/** A guest RETURNING to a possibly-live game (app relaunch, or waking from
 *  an iOS background freeze) holds stale state by definition — it missed
 *  everything since it went dark. Unlike the 0ms dead-host failover above,
 *  it must NOT insta-promote that stale snapshot: if discovering the
 *  still-live host takes longer than the candidate lease, the stale
 *  candidate commits, supersedes the live game, and reverts every score
 *  earned while the player was away. Join-first for a generous window;
 *  only a room that truly can't be found is worth resurrecting. */
export const RETURNING_GUEST_PROMOTE_MS = 8000;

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

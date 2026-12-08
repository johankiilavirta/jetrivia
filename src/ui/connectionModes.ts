import type { SessionMode } from '../session/sessionProvider';

/** Transport names on the connection toggle. */
export const CONNECTION_NAMES: Record<SessionMode, string> = {
  bluetooth: 'BLUETOOTH',
  nearby: 'WIFI',
  online: 'ONLINE',
};

/** Room names in hints such as "SHARE THIS LOCAL ROOM CODE". */
export const ROOM_NAMES: Record<SessionMode, string> = {
  bluetooth: 'BLUETOOTH',
  nearby: 'LOCAL',
  online: 'ONLINE',
};

/** Transports a host can pick, in toggle order. Browsers cannot use native
 *  Bluetooth/Multipeer APIs, and online play is hidden unless enabled. */
export function hostableConnectionModes(onlineEnabled: boolean, isWeb = false): SessionMode[] {
  if (isWeb) return onlineEnabled ? ['online'] : [];
  return onlineEnabled ? ['bluetooth', 'nearby', 'online'] : ['bluetooth', 'nearby'];
}

/** Whether a room transport is supported by this platform and build. */
export function isConnectionModeAvailable(
  mode: SessionMode,
  onlineEnabled: boolean,
  isWeb = false,
): boolean {
  if (mode === 'online') return onlineEnabled;
  return !isWeb;
}

/** Clamp a saved or requested preference to a mode valid on this platform. */
export function clampConnectionMode(
  mode: SessionMode,
  onlineEnabled: boolean,
  isWeb = false,
): SessionMode {
  if (isConnectionModeAvailable(mode, onlineEnabled, isWeb)) return mode;
  return isWeb || onlineEnabled ? 'online' : 'bluetooth';
}

/** The transport after `current` in toggle order (wrapping around). */
export function nextConnectionMode(current: SessionMode, modes: readonly SessionMode[]): SessionMode {
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

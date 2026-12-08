import type { SessionMode } from '../session/sessionProvider';

export const CONNECTION_NAMES: Record<SessionMode, string> = {
  bluetooth: 'BLUETOOTH',
  nearby: 'WIFI',
  online: 'ONLINE',
};

export const ROOM_NAMES: Record<SessionMode, string> = {
  bluetooth: 'BLUETOOTH',
  nearby: 'LOCAL',
  online: 'ONLINE',
};

export function hostableConnectionModes(onlineEnabled: boolean, isWeb = false): SessionMode[] {
  if (isWeb) return onlineEnabled ? ['online'] : [];
  return onlineEnabled ? ['bluetooth', 'nearby', 'online'] : ['bluetooth', 'nearby'];
}

export function isConnectionModeAvailable(
  mode: SessionMode,
  onlineEnabled: boolean,
  isWeb = false,
): boolean {
  if (mode === 'online') return onlineEnabled;
  return !isWeb;
}

export function clampConnectionMode(
  mode: SessionMode,
  onlineEnabled: boolean,
  isWeb = false,
): SessionMode {
  if (isConnectionModeAvailable(mode, onlineEnabled, isWeb)) return mode;
  return isWeb || onlineEnabled ? 'online' : 'bluetooth';
}

export function nextConnectionMode(current: SessionMode, modes: readonly SessionMode[]): SessionMode {
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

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

export function hostableConnectionModes(onlineEnabled: boolean): SessionMode[] {
  return onlineEnabled ? ['bluetooth', 'nearby', 'online'] : ['bluetooth', 'nearby'];
}

export function nextConnectionMode(current: SessionMode, modes: readonly SessionMode[]): SessionMode {
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

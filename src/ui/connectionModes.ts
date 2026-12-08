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

/** Transports a host can pick, in toggle order. Online play is hidden
 *  unless the build enables it. */
export function hostableConnectionModes(onlineEnabled: boolean): SessionMode[] {
  return onlineEnabled ? ['bluetooth', 'nearby', 'online'] : ['bluetooth', 'nearby'];
}

/** The transport after `current` in toggle order (wrapping around). */
export function nextConnectionMode(current: SessionMode, modes: readonly SessionMode[]): SessionMode {
  const index = modes.indexOf(current);
  return modes[(index + 1) % modes.length] ?? current;
}

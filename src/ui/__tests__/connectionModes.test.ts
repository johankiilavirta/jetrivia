import { describe, expect, it } from 'vitest';
import { CONNECTION_NAMES, ROOM_NAMES, hostableConnectionModes, nextConnectionMode } from '../connectionModes';

describe('connection modes', () => {
  it('offers online only when the build enables it', () => {
    expect(hostableConnectionModes(false)).toEqual(['bluetooth', 'nearby']);
    expect(hostableConnectionModes(true)).toEqual(['bluetooth', 'nearby', 'online']);
  });

  it('cycles through the offered modes and wraps around', () => {
    const modes = hostableConnectionModes(false);
    expect(nextConnectionMode('bluetooth', modes)).toBe('nearby');
    expect(nextConnectionMode('nearby', modes)).toBe('bluetooth');
    expect(nextConnectionMode('nearby', hostableConnectionModes(true))).toBe('online');
    expect(nextConnectionMode('online', hostableConnectionModes(true))).toBe('bluetooth');
  });

  it('falls back to the first mode when the current one is not offered', () => {
    expect(nextConnectionMode('online', hostableConnectionModes(false))).toBe('bluetooth');
  });

  it('names Wi-Fi rooms "local" in hints but "WIFI" on the toggle', () => {
    expect(CONNECTION_NAMES.nearby).toBe('WIFI');
    expect(ROOM_NAMES.nearby).toBe('LOCAL');
    expect(ROOM_NAMES.bluetooth).toBe('BLUETOOTH');
    expect(ROOM_NAMES.online).toBe('ONLINE');
  });
});

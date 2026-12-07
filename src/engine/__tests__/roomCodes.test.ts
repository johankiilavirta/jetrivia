import { describe, expect, it } from 'vitest';
import { connectionModeForRoomCode } from '../../session/roomCodes';

describe('connectionModeForRoomCode', () => {
  it('routes 100–399 to bluetooth sessions', () => {
    expect(connectionModeForRoomCode(100)).toBe('bluetooth');
    expect(connectionModeForRoomCode(274)).toBe('bluetooth');
    expect(connectionModeForRoomCode(399)).toBe('bluetooth');
  });

  it('routes 400–499 to nearby sessions', () => {
    expect(connectionModeForRoomCode(400)).toBe('nearby');
    expect(connectionModeForRoomCode(450)).toBe('nearby');
    expect(connectionModeForRoomCode(499)).toBe('nearby');
  });

  it('routes 500–999 to online sessions', () => {
    expect(connectionModeForRoomCode(500)).toBe('online');
    expect(connectionModeForRoomCode(682)).toBe('online');
    expect(connectionModeForRoomCode(999)).toBe('online');
  });

  it('rejects reserved and malformed codes', () => {
    expect(connectionModeForRoomCode(99)).toBeNull();
    expect(connectionModeForRoomCode(0)).toBeNull();
    expect(connectionModeForRoomCode(1000)).toBeNull();
    expect(connectionModeForRoomCode(682.5)).toBeNull();
    expect(connectionModeForRoomCode(Number.NaN)).toBeNull();
  });
});

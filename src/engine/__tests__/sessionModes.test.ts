import { describe, expect, it } from 'vitest';
import { canAutoRejoinAfterPeerDisconnect, isLocalSessionMode } from '../../session/sessionProvider';

describe('isLocalSessionMode', () => {
  it('is true for nearby and bluetooth only', () => {
    expect(isLocalSessionMode('nearby')).toBe(true);
    expect(isLocalSessionMode('bluetooth')).toBe(true);
    expect(isLocalSessionMode('online')).toBe(false);
  });
});

describe('canAutoRejoinAfterPeerDisconnect', () => {
  it('lets local-mode guests rejoin', () => {
    expect(canAutoRejoinAfterPeerDisconnect({ isHost: false, mode: 'nearby' })).toBe(true);
    expect(canAutoRejoinAfterPeerDisconnect({ isHost: false, mode: 'bluetooth' })).toBe(true);
  });

  it('never auto-rejoins hosts or online guests', () => {
    expect(canAutoRejoinAfterPeerDisconnect({ isHost: true, mode: 'nearby' })).toBe(false);
    expect(canAutoRejoinAfterPeerDisconnect({ isHost: false, mode: 'online' })).toBe(false);
  });
});

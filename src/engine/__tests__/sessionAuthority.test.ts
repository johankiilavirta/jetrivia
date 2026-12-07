import { describe, expect, it } from 'vitest';
import {
  authorityFromMessage,
  compareAuthority,
  compareAuthorityClaims,
  isMissedLiveness,
  isStaleAuthorityForSession,
  messageMatchesSessionAuthority,
  normalizeAuthorityStatus,
  pickAuthority,
  type AuthorityClaim,
} from '../../session/sessionAuthority';

const claim = (
  epoch: number,
  status: AuthorityClaim['status'],
  leaderId = 'leader-x',
  roomId = 'room-a',
): AuthorityClaim => ({ roomId, epoch, leaderId, status });

describe('compareAuthorityClaims', () => {
  it('lets a committed host beat a candidate at an identical triple', () => {
    expect(compareAuthorityClaims(claim(1, 'active'), claim(1, 'candidate'))).toBe(1);
    expect(compareAuthorityClaims(claim(1, 'candidate'), claim(1, 'active'))).toBe(-1);
  });

  it('lets epoch dominate status: a higher-epoch candidate beats a committed host', () => {
    expect(compareAuthorityClaims(claim(3, 'candidate'), claim(2, 'active'))).toBe(1);
    expect(compareAuthorityClaims(claim(2, 'active'), claim(3, 'candidate'))).toBe(-1);
  });

  it('lets roomId dominate everything else', () => {
    expect(compareAuthorityClaims(claim(1, 'candidate', 'leader-a', 'room-b'), claim(9, 'active', 'leader-z', 'room-a'))).toBe(1);
  });

  it('breaks equal-epoch equal-status ties on leaderId', () => {
    expect(compareAuthorityClaims(claim(2, 'active', 'leader-z'), claim(2, 'active', 'leader-a'))).toBe(1);
    expect(compareAuthorityClaims(claim(2, 'candidate', 'leader-a'), claim(2, 'candidate', 'leader-z'))).toBe(-1);
    expect(compareAuthorityClaims(claim(2, 'active'), claim(2, 'active'))).toBe(0);
  });

  it('degrades to plain compareAuthority when both sides are committed', () => {
    const pairs: [AuthorityClaim, AuthorityClaim][] = [
      [claim(1, 'active'), claim(2, 'active')],
      [claim(2, 'active', 'leader-a'), claim(2, 'active', 'leader-b')],
      [claim(2, 'active'), claim(2, 'active')],
      [claim(3, 'active', 'leader-a', 'room-b'), claim(2, 'active', 'leader-b', 'room-a')],
    ];
    for (const [a, b] of pairs) {
      expect(compareAuthorityClaims(a, b)).toBe(compareAuthority(a, b));
    }
  });
});

describe('normalizeAuthorityStatus', () => {
  it('passes candidate through and defaults everything else to active', () => {
    expect(normalizeAuthorityStatus('candidate')).toBe('candidate');
    expect(normalizeAuthorityStatus('active')).toBe('active');
    expect(normalizeAuthorityStatus(undefined)).toBe('active');
    expect(normalizeAuthorityStatus(null)).toBe('active');
    expect(normalizeAuthorityStatus('CANDIDATE')).toBe('active');
    expect(normalizeAuthorityStatus(42)).toBe('active');
  });
});

describe('authorityFromMessage', () => {
  it('returns null when the message carries no roomId', () => {
    expect(authorityFromMessage({ type: 'welcome' })).toBeNull();
    expect(authorityFromMessage({ roomId: 42 })).toBeNull();
  });

  it('reads the triple and normalizes epoch and leaderId', () => {
    expect(authorityFromMessage({ roomId: 'room-a', epoch: 3.7, leaderId: 'leader-x' }))
      .toEqual({ roomId: 'room-a', epoch: 3, leaderId: 'leader-x' });
    expect(authorityFromMessage({ roomId: 'room-a', epoch: -1, leaderId: '' }))
      .toEqual({ roomId: 'room-a', epoch: 1, leaderId: '' });
  });
});

describe('pickAuthority', () => {
  it('strips everything but the authority triple', () => {
    const session = { roomId: 'room-a', epoch: 2, leaderId: 'leader-x', isHost: true, playerName: 'Ann' };
    expect(pickAuthority(session)).toEqual({ roomId: 'room-a', epoch: 2, leaderId: 'leader-x' });
  });
});

describe('isMissedLiveness', () => {
  it('treats missed and dead as missed, anything else as live', () => {
    expect(isMissedLiveness({ state: 'missed' })).toBe(true);
    expect(isMissedLiveness({ state: 'dead' })).toBe(true);
    expect(isMissedLiveness({ state: 'connected' })).toBe(false);
    expect(isMissedLiveness({})).toBe(false);
  });
});

describe('messageMatchesSessionAuthority', () => {
  const session = { roomId: 'room-a', epoch: 2, leaderId: 'leader-x' };

  it('matches messages without an authority (legacy peers)', () => {
    expect(messageMatchesSessionAuthority({ type: 'host-liveness' }, session)).toBe(true);
  });

  it('matches only the exact same triple', () => {
    expect(messageMatchesSessionAuthority({ roomId: 'room-a', epoch: 2, leaderId: 'leader-x' }, session)).toBe(true);
    expect(messageMatchesSessionAuthority({ roomId: 'room-a', epoch: 3, leaderId: 'leader-x' }, session)).toBe(false);
    expect(messageMatchesSessionAuthority({ roomId: 'room-a', epoch: 2, leaderId: 'leader-y' }, session)).toBe(false);
    expect(messageMatchesSessionAuthority({ roomId: 'room-b', epoch: 2, leaderId: 'leader-x' }, session)).toBe(false);
  });
});

describe('isStaleAuthorityForSession', () => {
  const session = { roomId: 'room-a', epoch: 2, leaderId: 'leader-m' };

  it('treats a different room as stale', () => {
    expect(isStaleAuthorityForSession({ roomId: 'room-b', epoch: 9, leaderId: 'leader-z' }, session)).toBe(true);
  });

  it('treats an older epoch or lower leader as stale', () => {
    expect(isStaleAuthorityForSession({ roomId: 'room-a', epoch: 1, leaderId: 'leader-z' }, session)).toBe(true);
    expect(isStaleAuthorityForSession({ roomId: 'room-a', epoch: 2, leaderId: 'leader-a' }, session)).toBe(true);
  });

  it('accepts the same or a newer authority', () => {
    expect(isStaleAuthorityForSession({ roomId: 'room-a', epoch: 2, leaderId: 'leader-m' }, session)).toBe(false);
    expect(isStaleAuthorityForSession({ roomId: 'room-a', epoch: 3, leaderId: 'leader-a' }, session)).toBe(false);
  });
});

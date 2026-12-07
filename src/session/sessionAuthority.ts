export interface SessionAuthority {
  roomId: string;
  epoch: number;
  leaderId: string;
}

export function createRoomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createLeaderId(): string {
  return `leader-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function legacyRoomId(mode: string, roomCode: number): string {
  return `legacy-${mode}-${roomCode}`;
}

export function normalizeEpoch(value: unknown, fallback = 1): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

export function nextEpoch(epoch: number): number {
  return Math.max(1, Math.floor(epoch)) + 1;
}

export function normalizeLeaderId(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

export function compareAuthority(a: SessionAuthority, b: SessionAuthority): number {
  if (a.roomId !== b.roomId) return a.roomId > b.roomId ? 1 : -1;
  if (a.epoch !== b.epoch) return a.epoch > b.epoch ? 1 : -1;
  if (a.leaderId === b.leaderId) return 0;
  return a.leaderId > b.leaderId ? 1 : -1;
}

/** A committed host ('active') owns its authority; a 'candidate' is a
 *  failover host serving inside the lease window under the dead host's
 *  triple, ready to yield if the committed host reappears. */
export type AuthorityStatus = 'active' | 'candidate';

export interface AuthorityClaim extends SessionAuthority {
  status: AuthorityStatus;
}

/** Unknown/missing status (older builds don't send one) means committed. */
export function normalizeAuthorityStatus(value: unknown): AuthorityStatus {
  return value === 'candidate' ? 'candidate' : 'active';
}

/** Host-conflict ordering: roomId, then epoch, then committed beats
 *  candidate, then leaderId. Only used where two would-be hosts meet;
 *  guests keep using plain compareAuthority so a candidate reusing the
 *  dead host's triple is accepted for instant rejoin. */
export function compareAuthorityClaims(a: AuthorityClaim, b: AuthorityClaim): number {
  if (a.roomId !== b.roomId) return a.roomId > b.roomId ? 1 : -1;
  if (a.epoch !== b.epoch) return a.epoch > b.epoch ? 1 : -1;
  if (a.status !== b.status) return a.status === 'active' ? 1 : -1;
  if (a.leaderId === b.leaderId) return 0;
  return a.leaderId > b.leaderId ? 1 : -1;
}

export function authorityFromMessage(msg: Record<string, unknown>): SessionAuthority | null {
  return typeof msg.roomId === 'string'
    ? { roomId: msg.roomId, epoch: normalizeEpoch(msg.epoch), leaderId: normalizeLeaderId(msg.leaderId) }
    : null;
}

/** Narrow any object carrying an authority triple (e.g. a SavedSession)
 *  to just that triple, so extra fields never ride along on the wire. */
export function pickAuthority(session: SessionAuthority): SessionAuthority {
  return { roomId: session.roomId, epoch: session.epoch, leaderId: session.leaderId };
}

/** host-liveness (guest watching the host) and guest-liveness (host
 *  watching the guest) both carry a missed/dead/connected state. */
export function isMissedLiveness(msg: Record<string, unknown>): boolean {
  return msg.state === 'missed' || msg.state === 'dead';
}

export function messageMatchesSessionAuthority(msg: Record<string, unknown>, session: SessionAuthority): boolean {
  const authority = authorityFromMessage(msg);
  return !authority || compareAuthority(authority, pickAuthority(session)) === 0;
}

export function isStaleAuthorityForSession(authority: SessionAuthority, session: SessionAuthority): boolean {
  return authority.roomId !== session.roomId || compareAuthority(authority, pickAuthority(session)) < 0;
}

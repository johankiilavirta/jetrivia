export const CONNECTION_TIMEOUT_MS = 7000;

export const LOCAL_CONNECTION_TIMEOUT_MS = 3000;
export const RECONNECT_RETRY_MS = 3000;

/** How long a guest that lost its host keeps trying to rejoin before re-hosting
 *  from its snapshot. 0 is safe because the new host is a reversible candidate
 *  under the dead host's authority: it yields if the original host reappears
 *  within the ~3s lease (see localSessionProvider.ts). */
export const LOCAL_FAILOVER_PROMOTE_MS = 0;

/** A demoted host rejoins the newer host it just heard from, so it must not
 *  promote instantly (hostship would ping-pong); it waits this long first. */
export const DEMOTION_PROMOTE_GRACE_MS = 6000;

/** A guest returning after a relaunch or an iOS background freeze holds stale
 *  state. Promoting at once could commit over the live game and revert scores
 *  earned meanwhile, so it tries to rejoin for this long first. */
export const RETURNING_GUEST_PROMOTE_MS = 8000;

export interface SessionTimings {
  connectionTimeoutMs: number;
  localConnectionTimeoutMs: number;
  reconnectRetryMs: number;
  localFailoverPromoteMs: number;
  demotionPromoteGraceMs: number;
  returningGuestPromoteMs: number;
}

export const DEFAULT_SESSION_TIMINGS: SessionTimings = {
  connectionTimeoutMs: CONNECTION_TIMEOUT_MS,
  localConnectionTimeoutMs: LOCAL_CONNECTION_TIMEOUT_MS,
  reconnectRetryMs: RECONNECT_RETRY_MS,
  localFailoverPromoteMs: LOCAL_FAILOVER_PROMOTE_MS,
  demotionPromoteGraceMs: DEMOTION_PROMOTE_GRACE_MS,
  returningGuestPromoteMs: RETURNING_GUEST_PROMOTE_MS,
};

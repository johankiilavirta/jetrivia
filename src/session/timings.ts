/**
 * Shared connection, reconnect, and failover timing constants.
 * Pure data module with no Expo or React Native dependencies so both
 * `appConfig.ts` and `sessionController.ts` stay in lockstep.
 */

export const CONNECTION_TIMEOUT_MS = 7000;

/** Local (Bluetooth/nearby) join attempts fail fast: discovery + connect
 *  normally completes in 1-3s, so waiting the full online-relay timeout
 *  just slows down the rejoin retry loop. */
export const LOCAL_CONNECTION_TIMEOUT_MS = 3000;
export const RECONNECT_RETRY_MS = 3000;

/** How long a guest that lost its host retries reconnecting before
 *  promoting itself to host from the local snapshot. 0 = promote as soon
 *  as the heartbeat watchdog declares the host dead — safe because the
 *  promotion is a reversible CANDIDATE lease, not a committed takeover:
 *  the survivor re-hosts under the dead host's exact authority triple and
 *  only commits (epoch bump + fresh leaderId) once the provider's ~3s
 *  lease expires or a guest joins it. If the original committed host
 *  reappears within the lease, committed-beats-candidate demotes the
 *  stand-in and the original roles restore; anything the candidate did
 *  during the blip is discarded on resync. */
export const LOCAL_FAILOVER_PROMOTE_MS = 0;

/** A superseded host demoting itself joins the NEWER host, whose
 *  authority-hello it heard moments ago — so unlike a dead-host failover
 *  it must NOT promote instantly (that would steal hostship right back
 *  and epoch ping-pong forever). Give the join a real grace window; only
 *  if the newer host is truly gone does the demoted side take over. */
export const DEMOTION_PROMOTE_GRACE_MS = 6000;

/** A guest RETURNING to a possibly-live game (app relaunch, or waking from
 *  an iOS background freeze) holds stale state by definition — it missed
 *  everything since it went dark. Unlike the 0ms dead-host failover above,
 *  it must NOT insta-promote that stale snapshot: if discovering the
 *  still-live host takes longer than the candidate lease, the stale
 *  candidate commits, supersedes the live game, and reverts every score
 *  earned while the player was away. Join-first for a generous window;
 *  only a room that truly can't be found is worth resurrecting. */
export const RETURNING_GUEST_PROMOTE_MS = 8000;

/** Timing knobs `SessionController` accepts; tests shorten them. */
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

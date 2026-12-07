import { afterEach, describe, it, expect, vi } from 'vitest';
import { MockTransport } from '../mockTransport.js';
import { createInitialState } from '../reducer.js';
import { createServer, type Timer } from '../server.js';
import type { GameState } from '../types.js';

/** Multi-slot timer mock: the server keeps a window timer and one lock
 *  timer per buzzer pending at once. Timers are tracked in arming
 *  order; fire(i) runs and removes the i-th pending timer. */
function createMockTimer() {
  let nextId = 1;
  const pending = new Map<number, { cb: () => void; ms: number }>();
  let setCalls = 0;
  const timer: Timer = {
    set: (cb, ms) => {
      setCalls++;
      const id = nextId++;
      pending.set(id, { cb, ms });
      return id;
    },
    clear: (id) => {
      pending.delete(id as number);
    },
  };
  return {
    timer,
    /** Durations of all pending timers, in arming order. */
    pendingMs: () => [...pending.values()].map(t => t.ms),
    count: () => pending.size,
    /** Total timer.set() calls ever — detects unwanted re-arms. */
    setCalls: () => setCalls,
    fire: (index = 0) => {
      const entry = [...pending.entries()][index];
      if (!entry) throw new Error(`no pending timer at index ${index}`);
      pending.delete(entry[0]);
      entry[1].cb();
    },
  };
}

function lastStateFrom(messages: [string, string][]): { state: GameState; playerId: string } {
  const last = messages[messages.length - 1]!;
  return JSON.parse(last[1]);
}

function captureMessages(transport: MockTransport): [string, string][] {
  const messages: [string, string][] = [];
  transport.onMessage((from, msg) => messages.push([from, msg]));
  return messages;
}

const selectClueMsg = JSON.stringify({
  type: 'SELECT_CLUE',
  clue: { id: 1, category: 'Science', text: 'Q', answer: 'A', value: 200 },
});

afterEach(() => vi.restoreAllMocks());

describe('GameServer', () => {
  it('assigns players on connect and sends initial state', () => {
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p1Messages = captureMessages(p1);
    MockTransport.link(host, p1);

    expect(server.playerPeers.get('player1')).toBe('alice');
    const msg = lastStateFrom(p1Messages);
    expect(msg.state.status).toBe('CHOOSE_CLUE');
    expect(msg.playerId).toBe('alice');
  });

  it('assigns second player to remaining slot', () => {
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    expect(server.playerPeers.get('player1')).toBe('alice');
    expect(server.playerPeers.get('player2')).toBe('bob');
  });

  it('processes actions and broadcasts state to all peers', () => {
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    const p1Messages = captureMessages(p1);
    const p2Messages = captureMessages(p2);
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    // Player 1 (alice) selects a clue
    p1.send('host', selectClueMsg);

    const p1State = lastStateFrom(p1Messages);
    const p2State = lastStateFrom(p2Messages);
    expect(p1State.state.status).toBe('CLUE_READING');
    expect(p2State.state.status).toBe('CLUE_READING');
    expect(p1State.playerId).toBe('alice');
    expect(p2State.playerId).toBe('bob');
  });

  it('lets a client SKIP_CLUE — burns it and broadcasts to both players', () => {
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    const p1Messages = captureMessages(p1);
    const p2Messages = captureMessages(p2);
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    // Right-click / P key on the board sends SKIP_CLUE with a clue id.
    p1.send('host', JSON.stringify({ type: 'SKIP_CLUE', clueId: 7 }));

    const p1State = lastStateFrom(p1Messages);
    const p2State = lastStateFrom(p2Messages);
    expect(p1State.state.status).toBe('CHOOSE_CLUE');
    expect(p1State.state.burnedClueIds).toContain(7);
    // Server-authoritative: the burn reaches the *other* player too.
    expect(p2State.state.burnedClueIds).toContain(7);
  });

  it('injects playerId from peer mapping, ignores client-provided playerId', () => {
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p1Messages = captureMessages(p1);
    MockTransport.link(host, p1);

    // Client tries to act as bob, but they're mapped to alice
    p1.send('host', JSON.stringify({
      type: 'SELECT_CLUE',
      playerId: 'bob',
      clue: { id: 1, category: 'Science', text: 'Q', answer: 'A', value: 200 },
    }));

    const state = lastStateFrom(p1Messages);
    // Should work because server overrides playerId to 'alice'
    expect(state.state.status).toBe('CLUE_READING');
    expect(state.state.clueSelectPlayerId).toBe('alice');
  });

  it('ignores invalid JSON', () => {
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    MockTransport.link(host, p1);

    p1.send('host', 'not json!!!');
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
  });

  it('ignores actions from unknown peers', () => {
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob']);

    // Third peer connects but has no player slot
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    const p3 = new MockTransport('player3');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);
    MockTransport.link(host, p3);

    p3.send('host', selectClueMsg);

    expect(server.history.current.status).toBe('CHOOSE_CLUE');
  });

  it('ignores client-sent timer actions (TIMEOUT, BUZZER_OPEN, DISMISS_CLUE)', () => {
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    MockTransport.link(host, p1);
    MockTransport.link(host, new MockTransport('player2'));

    p1.send('host', selectClueMsg);
    expect(server.history.current.status).toBe('CLUE_READING');

    // A client can't skip the reading lockout...
    p1.send('host', JSON.stringify({ type: 'BUZZER_OPEN' }));
    expect(server.history.current.status).toBe('CLUE_READING');

    fire(); // legit server timer opens the window
    expect(server.history.current.status).toBe('BUZZ_OPEN');

    // ...nor force an expiry...
    p1.send('host', JSON.stringify({ type: 'TIMEOUT' }));
    expect(server.history.current.status).toBe('BUZZ_OPEN');

    fire(); // legit server timer expires the clue
    expect(server.history.current.status).toBe('CLUE_EXPIRED');

    // ...nor dismiss the lingering clue early
    p1.send('host', JSON.stringify({ type: 'DISMISS_CLUE' }));
    expect(server.history.current.status).toBe('CLUE_EXPIRED');
  });

  it('holds the buzzer for host narration and opens when speech finishes', () => {
    const { timer, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], {
      timer,
      hostPeerId: 'player1',
      narrationMaxMs: 1234,
      narrationEnabled: true,
    });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    expect(pendingMs()).toEqual([1234]);
    p1.send('host', JSON.stringify({ type: 'NARRATION_STARTED', clueId: 1 }));

    expect(server.history.current.status).toBe('CLUE_READING');
    expect(pendingMs()).toEqual([1234]);

    // A guest or a stale callback cannot release the reading lockout.
    p2.send('host', JSON.stringify({ type: 'NARRATION_FINISHED', clueId: 1 }));
    p1.send('host', JSON.stringify({ type: 'NARRATION_FINISHED', clueId: 99 }));
    expect(server.history.current.status).toBe('CLUE_READING');

    p1.send('host', JSON.stringify({ type: 'NARRATION_FINISHED', clueId: 1 }));
    expect(server.history.current.status).toBe('BUZZ_OPEN');
    expect(pendingMs()).toEqual([20000]);
  });

  it('uses a safety timeout if host narration never reports completion', () => {
    const { timer, pendingMs, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], {
      timer,
      hostPeerId: 'player1',
      narrationMaxMs: 4321,
    });
    const p1 = new MockTransport('player1');
    MockTransport.link(host, p1);

    p1.send('host', selectClueMsg);
    p1.send('host', JSON.stringify({ type: 'NARRATION_STARTED', clueId: 1 }));
    expect(pendingMs()).toEqual([4321]);

    fire();
    expect(server.history.current.status).toBe('BUZZ_OPEN');
  });

  it('resolves two player passes immediately, then dismisses after three seconds', () => {
    const { timer, pendingMs, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    p1.send('host', JSON.stringify({ type: 'PASS_CLUE' }));
    expect(server.history.current.status).toBe('CLUE_READING');
    p2.send('host', JSON.stringify({ type: 'PASS_CLUE' }));

    expect(server.history.current.status).toBe('CLUE_EXPIRED');
    expect(server.history.current.passedPlayerIds).toEqual(['alice', 'bob']);
    expect(pendingMs()).toEqual([3000]);

    fire();
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
    expect(server.history.current.burnedClueIds).toContain(1);
  });

  it('allows either client to tap-dismiss only the three-second pass reveal', () => {
    const { timer, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    p1.send('host', JSON.stringify({ type: 'PASS_CLUE' }));
    p2.send('host', JSON.stringify({ type: 'PASS_CLUE' }));
    expect(pendingMs()).toEqual([3000]);

    p1.send('host', JSON.stringify({ type: 'DISMISS_CLUE' }));
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
    expect(pendingMs()).toEqual([]);
  });

  it('withdraws a synced pass when that player opens the answer keyboard', () => {
    const { timer, fire, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire();
    p1.send('host', JSON.stringify({ type: 'PASS_CLUE' }));
    expect(server.history.current.passedPlayerIds).toEqual(['alice']);

    p1.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.passedPlayerIds).toEqual([]);
    expect(server.history.current.buzzes).toHaveLength(1);
    expect(server.history.current.buzzes[0]).toMatchObject({
      playerId: 'alice', answer: '', locked: false,
    });
    expect(pendingMs()).toEqual([20000, 20000]);
  });

  it('cancels an unlocked answer timer when that player changes an empty answer to a pass', () => {
    const { timer, fire, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire();
    p1.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(pendingMs()).toEqual([20000, 20000]);

    p1.send('host', JSON.stringify({ type: 'PASS_CLUE' }));
    expect(server.history.current.buzzes).toEqual([]);
    expect(pendingMs()).toEqual([20000]);
  });

  it('judges a typed answer when the other player passes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { timer, fire, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // reading ends → BUZZ_OPEN
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLUTO' }));
    p1.send('host', JSON.stringify({ type: 'PASS_CLUE' }));

    // Passing closes the buzz window but leaves Bob's answer timer alive.
    expect(server.history.current.status).toBe('ANSWERING');
    expect(pendingMs()).toEqual([20000]);

    fire(); // Bob's shared-deadline timer locks his typed answer
    expect(server.history.current.status).toBe('REVEAL');
    expect(server.history.current.buzzes).toEqual([
      { playerId: 'bob', answer: 'PLUTO', locked: true, reactionMs: 0 },
    ]);
  });

  it('handles undo', () => {
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob']);

    const p1 = new MockTransport('player1');
    const p1Messages = captureMessages(p1);
    MockTransport.link(host, p1);

    p1.send('host', selectClueMsg);

    expect(lastStateFrom(p1Messages).state.status).toBe('CLUE_READING');

    p1.send('host', JSON.stringify({ type: 'UNDO' }));

    expect(lastStateFrom(p1Messages).state.status).toBe('CHOOSE_CLUE');
  });

  it('undo skips intermediate states and stops at CHOOSE_CLUE', () => {
    const { timer, fire, pendingMs, count } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(pendingMs()).toEqual([20000, 20000]); // window + bob's typing timer

    // Undo skips ANSWERING/BUZZ_OPEN/CLUE_READING back to the board
    p1.send('host', JSON.stringify({ type: 'UNDO' }));
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
    expect(server.history.current.buzzes).toEqual([]);
    expect(pendingMs()).toEqual([]);
    expect(count()).toBe(0);
  });

  it('redo after full undo fast-forwards to REVEAL and broadcasts flags', () => {
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    const p1Messages = captureMessages(p1);
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    // Play a full clue: select, buzz, lock, judge both
    p1.send('host', selectClueMsg);
    fire(); // reading lockout ends → buzz window
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'guess' }));
    fire(); // buzz window closes → REVEAL
    expect(server.history.current.status).toBe('REVEAL');
    p2.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'bob', correct: true }));
    expect(server.history.current.status).toBe('CHOOSE_CLUE');

    // Undo repeatedly until nothing is left to undo
    p1.send('host', JSON.stringify({ type: 'UNDO' })); // → REVEAL
    expect(server.history.current.status).toBe('REVEAL');
    p1.send('host', JSON.stringify({ type: 'UNDO' })); // → initial board
    expect(server.history.current.status).toBe('CHOOSE_CLUE');

    // Client should now see canUndo=false, canRedo=true
    let msg = JSON.parse(p1Messages[p1Messages.length - 1]![1]);
    expect(msg.canUndo).toBe(false);
    expect(msg.canRedo).toBe(true);

    // Redo fast-forwards past intermediates and stops at REVEAL
    p1.send('host', JSON.stringify({ type: 'REDO' }));
    expect(server.history.current.status).toBe('REVEAL');
    msg = JSON.parse(p1Messages[p1Messages.length - 1]![1]);
    expect(msg.state.status).toBe('REVEAL');
    expect(msg.canUndo).toBe(true);
    expect(msg.canRedo).toBe(true);

    // Redo again lands back at the post-judging board
    p1.send('host', JSON.stringify({ type: 'REDO' }));
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
    expect(server.history.current.players['bob']!.score).toBe(200);
    msg = JSON.parse(p1Messages[p1Messages.length - 1]![1]);
    expect(msg.canRedo).toBe(false);
  });

  it('runs the full phase cascade: reading → buzz window → expired → board', () => {
    const { timer, fire, pendingMs, count } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p1Messages = captureMessages(p1);
    MockTransport.link(host, p1);
    MockTransport.link(host, new MockTransport('player2'));

    p1.send('host', selectClueMsg);
    expect(lastStateFrom(p1Messages).state.status).toBe('CLUE_READING');
    // Dynamic reading time is universally shortened by 30%.
    expect(pendingMs().length).toBe(1);
    expect(pendingMs()[0]).toBeGreaterThanOrEqual(3500);
    expect(pendingMs()[0]).toBeLessThanOrEqual(6300);

    fire();
    expect(lastStateFrom(p1Messages).state.status).toBe('BUZZ_OPEN');
    expect(pendingMs()).toEqual([20000]); // buzzerMs

    fire();
    expect(lastStateFrom(p1Messages).state.status).toBe('CLUE_EXPIRED');
    expect(lastStateFrom(p1Messages).state.activeClue!.id).toBe(1);
    expect(pendingMs()).toEqual([5000]); // dismissMs

    fire();
    const final = lastStateFrom(p1Messages).state;
    expect(final.status).toBe('CHOOSE_CLUE');
    expect(final.burnedClueIds).toContain(1);
    expect(final.currentTurnPlayerId).toBe('alice');
    expect(count()).toBe(0); // no timer on the board
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
  });

  it('uses configured phase durations', () => {
    const { timer, fire, pendingMs } = createMockTimer();
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob'], { timer, readingMs: 100, buzzerMs: 200, dismissMs: 300 });

    const p1 = new MockTransport('player1');
    MockTransport.link(host, p1);

    p1.send('host', selectClueMsg);
    expect(pendingMs()).toEqual([70]);
    fire();
    expect(pendingMs()).toEqual([200]);
    fire();
    expect(pendingMs()).toEqual([300]);
  });

  it('rejects buzzes during the reading lockout', () => {
    const { timer } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);

    // Bob buzzes before the reading timer fires — rejected
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.status).toBe('CLUE_READING');
    expect(server.history.current.buzzes).toEqual([]);
  });

  it('BUZZ and SET_ANSWER do not reset the window timer', () => {
    const { timer, fire, pendingMs, setCalls } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens
    const callsAfterOpen = setCalls();

    // Bob buzzes: only his lock timer is added — the window timer
    // (armed first, so still at index 0) keeps running untouched.
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(pendingMs()).toEqual([20000, 20000]);
    expect(setCalls()).toBe(callsAfterOpen + 1);

    // Typing arms nothing new either
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLU' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLUTO' }));
    expect(setCalls()).toBe(callsAfterOpen + 1);
    expect(pendingMs()).toEqual([20000, 20000]);

    // The untouched window timer is still the one that fires TIMEOUT
    fire(0);
    expect(server.history.current.status).toBe('ANSWERING');
  });

  it('staggered buzzes share the original deadline; locks clear their timers', () => {
    const { timer, fire, pendingMs, count } = createMockTimer();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens

    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(pendingMs()).toEqual([20000, 20000]); // window + bob

    // Alice buzzes five seconds later: everyone is in, so the window timer
    // clears. Her lock timer gets only the 15s left on the same deadline;
    // Bob's existing timer remains untouched.
    now.mockReturnValue(6000);
    p1.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.status).toBe('ANSWERING');
    expect(pendingMs()).toEqual([20000, 15000]); // bob, alice

    // Bob swipe-locks: his timer is cleared, alice's remains
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'PLUTO' }));
    expect(count()).toBe(1);
    expect(server.history.current.status).toBe('ANSWERING');

    // Alice's lock timer expires: she locks with her synced text → REVEAL
    fire(0);
    expect(server.history.current.status).toBe('REVEAL');
    expect(count()).toBe(0); // REVEAL is untimed — judging is manual
  });

  it('a late buzz gets only the time remaining on the shared window', () => {
    const { timer, fire, pendingMs } = createMockTimer();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens

    // Bob buzzes 18s into the original 20s window. His answer must lock at
    // that original deadline; the buzz must not grant a fresh 20 seconds.
    now.mockReturnValue(19000);
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(pendingMs()).toEqual([20000, 2000]);
    fire(0); // window TIMEOUT → ANSWERING
    expect(server.history.current.status).toBe('ANSWERING');

    // Bob's remaining lock timer survives the phase change, never re-armed.
    expect(pendingMs()).toEqual([2000]);

    fire(0); // his time runs out → all locked → REVEAL
    expect(server.history.current.status).toBe('REVEAL');
  });

  it('timer-fired lock keeps the last synced text', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens

    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'HALF TY' }));
    fire(1); // bob's lock timer fires before he locks

    const buzz = server.history.current.buzzes[0]!;
    expect(buzz).toEqual({ playerId: 'bob', answer: 'HALF TY', locked: true, reactionMs: 0 });
  });

  it('cannot lock or type for the opponent', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens

    p2.send('host', JSON.stringify({ type: 'BUZZ' }));

    // Alice (hasn't buzzed) tries to type/lock as bob — the server
    // overrides playerId to alice, and the reducer rejects a non-buzzer.
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', playerId: 'bob', text: 'HIJACK' }));
    p1.send('host', JSON.stringify({ type: 'LOCK_ANSWER', playerId: 'bob', answer: 'HIJACK' }));

    expect(server.history.current.buzzes).toEqual([
      { playerId: 'bob', answer: '', locked: false, reactionMs: 0 },
    ]);
  });

  it('SET_ANSWER is transient: undo skips keystrokes and the whole clue', () => {
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens

    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'P' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLUTO' }));

    p1.send('host', JSON.stringify({ type: 'UNDO' }));
    // Undo rewinds the entire clue back to the board
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
    expect(server.history.current.buzzes).toEqual([]);
  });

  it('full happy path: both buzz, both answer, judging walks buzz order', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const { timer, fire, count } = createMockTimer();
    const host = new MockTransport('host');
    createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    const p1Messages = captureMessages(p1);
    const p2Messages = captureMessages(p2);
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    // Alice selects a $400 clue
    p1.send('host', JSON.stringify({
      type: 'SELECT_CLUE',
      clue: { id: 1, category: 'Science', text: 'Q', answer: 'A', value: 400 },
    }));

    fire(); // reading lockout ends

    // Bob buzzes first, alice second — both type simultaneously
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    p1.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(lastStateFrom(p2Messages).state.status).toBe('ANSWERING');

    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'WRONG GUESS' }));
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'RIGHT ANSW' }));

    // Both swipe-lock; the last lock reveals
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'WRONG GUESS' }));
    p1.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'RIGHT ANSWER' }));

    const reveal = lastStateFrom(p1Messages).state;
    expect(reveal.status).toBe('REVEAL');
    expect(reveal.buzzes).toEqual([
      { playerId: 'bob', answer: 'WRONG GUESS', locked: true, reactionMs: 0 },
      { playerId: 'alice', answer: 'RIGHT ANSWER', locked: true, reactionMs: 0 },
    ]);
    expect(count()).toBe(0); // no timers during the reveal

    // Bob (first buzzer) is judged wrong: −400, alice's answer goes up
    p2.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'bob', correct: false }));
    let state = lastStateFrom(p1Messages).state;
    expect(state.status).toBe('REVEAL');
    expect(state.players['bob']!.score).toBe(-400);

    // Alice is judged correct: +400, she picks next
    p1.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'alice', correct: true }));
    state = lastStateFrom(p1Messages).state;
    expect(state.status).toBe('CHOOSE_CLUE');
    expect(state.players['alice']!.score).toBe(400);
    expect(state.currentTurnPlayerId).toBe('alice');
    expect(state.burnedClueIds).toContain(1);
    expect(count()).toBe(0);
  });
});

describe('GameServer buzz reaction time', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stamps server-measured reactionMs, overwriting any forged client value', () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // window opens at t=100_000

    now = 100_750;
    // The client forges a 1ms reaction — the server's measurement wins.
    p2.send('host', JSON.stringify({ type: 'BUZZ', reactionMs: 1 }));

    expect(server.history.current.players['bob']).toMatchObject({
      buzzCount: 1,
      firstBuzzCount: 1,
      reactionMsTotal: 750,
    });
    expect(server.history.current.buzzes[0]).toMatchObject({ reactionMs: 750 });

    now = 103_000;
    p1.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.players['alice']).toMatchObject({
      buzzCount: 1,
      firstBuzzCount: 0,
      reactionMsTotal: 3000,
    });
  });

  it('locks an early buzzer out for 250ms and marks the eventual reaction time', () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], {
      timer,
      buzzPenaltyEnabled: true,
    });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    expect(server.history.current.buzzPenaltyEnabled).toBe(true);

    now = 2_000;
    p2.send('host', JSON.stringify({ type: 'BUZZ', earlyAttempt: true }));
    expect(server.history.current.buzzes).toEqual([]);

    now = 2_050;
    p2.send('host', JSON.stringify({ type: 'BUZZ', earlyAttempt: true }));

    now = 2_100;
    fire(); // window opens while Bob still has 150ms of lockout left

    now = 2_200;
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.buzzes).toEqual([]);

    now = 2_250;
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    expect(server.history.current.buzzes).toEqual([
      {
        playerId: 'bob',
        answer: '',
        locked: false,
        reactionMs: 150,
        earlyBuzz: true,
      },
    ]);
  });

  it('does not trust a client-forged early-buzz display marker', () => {
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire();
    p2.send('host', JSON.stringify({ type: 'BUZZ', earlyBuzz: true }));

    expect(server.history.current.buzzes[0]?.earlyBuzz).toBeUndefined();
  });

  it('uses latency-neutral buzzReactionMs for both buzz ordering and reactionMs stats', () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    now = 105_000;
    fire();

    // Alice (host) taps 108ms after BUZZ_OPEN. Bob (remote) taps 74ms after
    // his device received BUZZ_OPEN, but network RTT makes his packet land at +194ms.
    now = 105_108;
    p1.send('host', JSON.stringify({ type: 'BUZZ', buzzReactionMs: 108 }));
    now = 105_194;
    p2.send('host', JSON.stringify({ type: 'BUZZ', buzzReactionMs: 74.4 }));

    expect(server.history.current.buzzes).toEqual([
      { playerId: 'bob', answer: '', locked: false, reactionMs: 74 },
      { playerId: 'alice', answer: '', locked: false, reactionMs: 108 },
    ]);
    expect(server.history.current.players['bob']).toMatchObject({
      firstBuzzCount: 1,
      reactionMsTotal: 74,
    });
    expect(server.history.current.players['alice']).toMatchObject({
      firstBuzzCount: 0,
      reactionMsTotal: 108,
    });
  });

  it('caps buzzReactionMs at the server-measured reaction time', () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    now = 105_000;
    fire();

    now = 105_120;
    p2.send('host', JSON.stringify({ type: 'BUZZ', buzzReactionMs: 500 }));

    expect(server.history.current.buzzes[0]).toMatchObject({
      playerId: 'bob',
      reactionMs: 120,
    });
  });

  it('orders buzzes by legacy client clue-receipt delta and aligns reactionMs', () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    now = 105_000;
    fire();

    // Alice's loopback message reaches the server first, but her device took
    // 25ms longer from receiving the clue to tapping than Bob's did.
    now = 105_100;
    p1.send('host', JSON.stringify({ type: 'BUZZ', buzzElapsedMs: 5100 }));
    now = 105_350;
    p2.send('host', JSON.stringify({ type: 'BUZZ', buzzElapsedMs: 5075 }));

    expect(server.history.current.buzzes.map(buzz => buzz.playerId)).toEqual(['bob', 'alice']);
    expect(server.history.current.buzzes.map(buzz => buzz.reactionMs)).toEqual([75, 100]);
    expect(server.history.current.players['bob']).toMatchObject({ firstBuzzCount: 1, reactionMsTotal: 75 });
    expect(server.history.current.players['alice']).toMatchObject({ firstBuzzCount: 0, reactionMsTotal: 100 });
  });

  it('overwrites a client-forged server insertion position', () => {
    let now = 100_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    now = 105_000;
    fire();
    now = 105_100;
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    now = 105_200;
    p1.send('host', JSON.stringify({ type: 'BUZZ', buzzPosition: 0 }));

    expect(server.history.current.buzzes.map(buzz => buzz.playerId)).toEqual(['bob', 'alice']);
  });
});

describe('GameServer Final Wager undo/redo', () => {
  const finalClue = {
    category: 'WORLD CAPITALS',
    text: 'Australia moved its capital to this purpose-built city in 1927',
    answer: 'What is Canberra',
  };

  /** One-clue board: skipping it drops into Final Wager, then both
   *  players wager (alice 500, bob 300) and answer, landing in REVEAL.
   *  Scores are seeded (alice 1500, bob 700) so the wagers are legal —
   *  wagers clamp down to what the player actually has. */
  function setupFinalReveal() {
    const mock = createMockTimer();
    const host = new MockTransport('host');
    const initial = createInitialState(['Alice', 'Bob'], 1, finalClue);
    initial.players['alice']!.score = 1500;
    initial.players['bob']!.score = 700;
    const server = createServer(host, [], {
      timer: mock.timer,
      initialState: initial,
    });
    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', JSON.stringify({ type: 'SKIP_CLUE', clueId: 1 }));
    // Wagers
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', text: '500' }));
    p1.send('host', JSON.stringify({ type: 'LOCK_ANSWER' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: '300' }));
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER' }));
    // Answers
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'CANBERRA' }));
    p1.send('host', JSON.stringify({ type: 'LOCK_ANSWER' }));
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'SYDNEY' }));
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER' }));
    expect(server.history.current.status).toBe('REVEAL');
    return { server, p1, p2 };
  }

  it('undoing a verdict restores the judged buzz so the player can be re-judged', () => {
    const { server, p1 } = setupFinalReveal();

    p1.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'alice', correct: false }));
    expect(server.history.current.players['alice']!.score).toBe(1000); // 1500 - 500
    expect(server.history.current.buzzes.map(b => b.playerId)).toEqual(['bob']);

    p1.send('host', JSON.stringify({ type: 'UNDO' }));
    const state = server.history.current;
    expect(state.status).toBe('REVEAL');
    expect(state.buzzes).toHaveLength(2);
    expect(state.players['alice']!.score).toBe(1500);
    expect(state.players['alice']!.incorrect).toBe(0);
  });

  it('undoing from GAME_OVER rewinds one verdict, not the whole final round', () => {
    const { server, p1 } = setupFinalReveal();

    p1.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'alice', correct: true }));
    p1.send('host', JSON.stringify({ type: 'JUDGE_ANSWER', playerId: 'bob', correct: false }));
    expect(server.history.current.status).toBe('GAME_OVER');

    p1.send('host', JSON.stringify({ type: 'UNDO' }));
    const state = server.history.current;
    expect(state.status).toBe('REVEAL');
    // Bob's verdict is undone (his buzz is back), alice's stands.
    expect(state.buzzes.map(b => b.playerId)).toEqual(['bob']);
    expect(state.players['alice']!.score).toBe(2000); // 1500 + 500
    expect(state.players['bob']!.score).toBe(700);
  });

  it('undo steps through the final round one lock at a time, not straight to the board', () => {
    const { server, p1 } = setupFinalReveal();
    const undo = () => p1.send('host', JSON.stringify({ type: 'UNDO' }));

    undo(); // bob's answer lock
    expect(server.history.current.status).toBe('FINAL_ANSWER');
    expect(server.history.current.buzzes.find(b => b.playerId === 'bob')).toMatchObject({
      answer: 'SYDNEY',
      locked: false,
    });

    undo(); // alice's answer lock
    expect(server.history.current.status).toBe('FINAL_ANSWER');
    expect(server.history.current.buzzes.every(b => !b.locked)).toBe(true);

    undo(); // bob's wager lock
    expect(server.history.current.status).toBe('FINAL_WAGER');

    undo(); // alice's wager lock
    expect(server.history.current.status).toBe('FINAL_WAGER');
    expect(server.history.current.buzzes.every(b => !b.locked)).toBe(true);

    undo(); // entering Final Wager itself
    expect(server.history.current.status).toBe('CHOOSE_CLUE');
  });

  it('redo from the board stops at the wager, not deep inside the final round', () => {
    const { server, p1 } = setupFinalReveal();
    for (let i = 0; i < 5; i++) p1.send('host', JSON.stringify({ type: 'UNDO' }));
    expect(server.history.current.status).toBe('CHOOSE_CLUE');

    p1.send('host', JSON.stringify({ type: 'REDO' }));
    expect(server.history.current.status).toBe('FINAL_WAGER');
    expect(server.history.current.buzzes.every(b => !b.locked)).toBe(true);
  });
});

describe('GameServer Final phase deadlines', () => {
  function setupFinalAnswer() {
    const clock = createMockTimer();
    const host = new MockTransport('host');
    const initial = createInitialState(
      ['Alice', 'Bob'],
      1,
      {
        category: 'WORLD CAPITALS',
        text: 'Australia moved its capital to this city in 1927',
        answer: 'What is Canberra',
      },
    );
    initial.players['alice']!.score = 1500;
    initial.players['bob']!.score = 700;
    const server = createServer(host, [], {
      timer: clock.timer,
      initialState: initial,
    });
    const alice = new MockTransport('alice-phone');
    const bob = new MockTransport('bob-phone');
    MockTransport.link(host, alice);
    MockTransport.link(host, bob);

    alice.send('host', JSON.stringify({ type: 'SKIP_CLUE', clueId: 1 }));
    alice.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: '500' }));
    bob.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: '300' }));

    expect(server.history.current.status).toBe('FINAL_ANSWER');
    expect(clock.pendingMs()).toEqual([30000]);
    return { clock, server, alice, bob };
  }

  it('keeps one shared deadline and does not reveal after only one answer', () => {
    const { clock, server, alice } = setupFinalAnswer();

    alice.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'CANBERRA' }));

    expect(server.history.current.status).toBe('FINAL_ANSWER');
    expect(server.history.current.buzzes.find(b => b.playerId === 'bob')?.locked).toBe(false);
    expect(clock.pendingMs()).toEqual([30000]);
  });

  it('reveals at the shared deadline even when the other player never types', () => {
    const { clock, server, alice } = setupFinalAnswer();
    alice.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'CANBERRA' }));

    clock.fire();

    expect(server.history.current.status).toBe('REVEAL');
    expect(server.history.current.buzzes).toEqual([
      { playerId: 'alice', answer: 'CANBERRA', locked: true },
      { playerId: 'bob', answer: '', locked: true },
    ]);
    expect(clock.pendingMs()).toEqual([]);
  });

  it('reveals early only after both players answer or explicitly skip', () => {
    const { clock, server, alice, bob } = setupFinalAnswer();
    alice.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'CANBERRA' }));
    expect(server.history.current.status).toBe('FINAL_ANSWER');

    // An empty locked answer is an explicit skip.
    bob.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: '' }));

    expect(server.history.current.status).toBe('REVEAL');
    expect(server.history.current.buzzes.find(b => b.playerId === 'bob')).toEqual({
      playerId: 'bob',
      answer: '',
      locked: true,
    });
    expect(clock.pendingMs()).toEqual([]);
  });
});

describe('ANSWER_UPDATE delta', () => {
  function setupBuzzed() {
    const { timer, fire } = createMockTimer();
    const host = new MockTransport('host');
    const server = createServer(host, ['Alice', 'Bob'], { timer });

    const p1 = new MockTransport('player1');
    const p2 = new MockTransport('player2');
    MockTransport.link(host, p1);
    MockTransport.link(host, p2);

    p1.send('host', selectClueMsg);
    fire(); // reading ends, window opens
    p2.send('host', JSON.stringify({ type: 'BUZZ' }));
    return { server, p1, p2 };
  }

  it('SET_ANSWER broadcasts a small delta to every peer instead of a snapshot', () => {
    const { server, p1, p2 } = setupBuzzed();
    const p1Messages = captureMessages(p1);
    const p2Messages = captureMessages(p2);

    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLU' }));

    // Server state is updated as before...
    expect(server.history.current.buzzes[0]!.answer).toBe('PLU');

    // ...but the wire carries only the delta, on both legs (typer included).
    for (const messages of [p1Messages, p2Messages]) {
      expect(messages).toHaveLength(1);
      expect(JSON.parse(messages[0]![1])).toEqual({
        type: 'ANSWER_UPDATE',
        playerId: 'bob',
        clueId: 1,
        text: 'PLU',
      });
    }
  });

  it('rejected SET_ANSWER (no buzz) broadcasts nothing', () => {
    const { p1, p2 } = setupBuzzed();
    const p1Messages = captureMessages(p1);

    // Alice never buzzed — the reducer rejects her keystroke.
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'SNEAKY' }));
    expect(p1Messages).toHaveLength(0);

    // Post-lock keystrokes are rejected too.
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'PLUTO' }));
    const afterLock = captureMessages(p2);
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLUTO X' }));
    expect(afterLock).toHaveLength(0);
  });

  it('LOCK_ANSWER still broadcasts a full snapshot carrying the final text', () => {
    const { p1, p2 } = setupBuzzed();
    p2.send('host', JSON.stringify({ type: 'SET_ANSWER', text: 'PLU' }));

    const p1Messages = captureMessages(p1);
    p2.send('host', JSON.stringify({ type: 'LOCK_ANSWER', answer: 'PLUTO' }));

    const last = lastStateFrom(p1Messages);
    expect(last.state.buzzes[0]).toMatchObject({ playerId: 'bob', answer: 'PLUTO', locked: true });
  });

  it('Final Wager typing uses the sentinel clue id', () => {
    const { timer } = createMockTimer();
    const host = new MockTransport('host');
    const initial = createInitialState(['Alice', 'Bob'], 1, {
      category: 'WORLD CAPITALS',
      text: 'Australia moved its capital to this purpose-built city in 1927',
      answer: 'What is Canberra',
    });
    initial.players['alice']!.score = 1500;
    const server = createServer(host, [], { timer, initialState: initial });
    const p1 = new MockTransport('player1');
    MockTransport.link(host, p1);

    // Skipping the only clue drops into the Final Wager wager phase.
    p1.send('host', JSON.stringify({ type: 'SKIP_CLUE', clueId: 1 }));
    expect(server.history.current.status).toBe('FINAL_WAGER');

    const p1Messages = captureMessages(p1);
    p1.send('host', JSON.stringify({ type: 'SET_ANSWER', text: '500' }));

    expect(server.history.current.buzzes.find(b => b.playerId === 'alice')!.answer).toBe('500');
    const delta = JSON.parse(p1Messages[p1Messages.length - 1]![1]);
    expect(delta).toMatchObject({ type: 'ANSWER_UPDATE', playerId: 'alice', clueId: -1, text: '500' });
  });
});

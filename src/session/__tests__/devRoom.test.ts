import { describe, expect, it, vi } from 'vitest';
import { runDevRoom, type DevRoomHost, type SessionDevRoomOptions } from '../devRoom';
import { FakeSessionProvider } from './fakeSessionProvider';

const OPTIONS: SessionDevRoomOptions = {
  roomCode: 4242,
  playerName: 'Dev',
  relayHost: 'localhost',
  relayPort: '8787',
  devPlayers: 2,
  devGame: 7,
  textToSpeechEnabled: false,
  buzzPenaltyEnabled: true,
};

function makeHost(current = true) {
  let peerId: string | null = null;
  const host = {
    isCurrent: vi.fn(() => current),
    myPeerId: () => peerId,
    setMyPeerId: vi.fn((id: string) => {
      peerId = id;
    }),
    showLobby: vi.fn(),
    setLobbyPlayers: vi.fn(),
    setLobbyError: vi.fn(),
    handleStateUpdate: vi.fn(),
    enterGame: vi.fn(),
  } satisfies DevRoomHost;
  return host;
}

function makeTransport(peerId = 'peer-1'): FakeSessionProvider {
  return new FakeSessionProvider('online', 'guest', 'ws://localhost:8787', peerId);
}

describe('runDevRoom', () => {
  it('joins the fixed room as a guest once the transport is ready', async () => {
    const transport = makeTransport();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    expect(host.setMyPeerId).toHaveBeenCalledWith('peer-1');
    expect(transport.joinedRooms).toEqual([{ roomCode: 4242, playerName: 'Dev', authority: undefined }]);
    expect(host.showLobby).toHaveBeenCalledWith(false);
  });

  it('recreates the room at the same code when it does not exist yet', () => {
    const transport = makeTransport();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);

    transport.emitControl({ type: 'room-error', message: 'Room not found' });
    expect(transport.createdRooms).toEqual([
      { playerName: 'Dev', roomCode: 4242, authority: undefined, options: undefined },
    ]);
    expect(host.setLobbyError).not.toHaveBeenCalled();

    transport.emitControl({ type: 'room-created', roomCode: 4242 });
    expect(host.showLobby).toHaveBeenCalledWith(true);

    transport.emitControl({ type: 'room-error', message: 'Relay unavailable' });
    expect(host.setLobbyError).toHaveBeenCalledWith('Relay unavailable');
  });

  it('auto-starts only when enough players are in and this device hosts', async () => {
    const transport = makeTransport('peer-1');
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emitControl({ type: 'lobby-update', players: [{ peerId: 'peer-1', name: 'Dev', isHost: true }] });
    expect(transport.startedGames).toEqual([]);

    transport.emitControl({
      type: 'lobby-update',
      players: [
        { peerId: 'peer-1', name: 'Dev', isHost: true },
        { peerId: 'peer-2', name: 'Other', isHost: false },
      ],
    });
    expect(transport.startedGames).toEqual([{ gameId: 7, textToSpeechEnabled: false, buzzPenaltyEnabled: true }]);
  });

  it('does not auto-start from a guest device', async () => {
    const transport = makeTransport('peer-2');
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emitControl({
      type: 'lobby-update',
      players: [
        { peerId: 'peer-1', name: 'Host', isHost: true },
        { peerId: 'peer-2', name: 'Dev', isHost: false },
      ],
    });
    expect(host.setLobbyPlayers).toHaveBeenCalledTimes(1);
    expect(transport.startedGames).toEqual([]);
  });

  it('enters the game with its board when the game starts', () => {
    const transport = makeTransport();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);

    transport.emitControl({ type: 'game-started', serverPeerId: 'server', board: null });
    expect(host.enterGame).toHaveBeenCalledWith('server', null);
  });

  it('goes quiet and stops its transport once superseded', async () => {
    const transport = makeTransport();
    const host = makeHost(false);
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emitControl({ type: 'room-created', roomCode: 4242 });
    expect(transport.isClosed).toBe(true);
    expect(transport.joinedRooms).toEqual([]);
    expect(host.showLobby).not.toHaveBeenCalled();
  });
});

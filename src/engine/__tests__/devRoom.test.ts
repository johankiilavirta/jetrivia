import { describe, expect, it, vi } from 'vitest';
import { runDevRoom, type DevRoomHost, type SessionDevRoomOptions } from '../../session/devRoom';
import type {
  SessionControlMessage,
  SessionProvider,
  StartGameOptions,
} from '../../session/sessionProvider';

class FakeProvider implements SessionProvider {
  readonly mode = 'online' as const;
  readonly ready: Promise<string>;
  isClosed = false;
  joined: Array<{ roomCode: number; playerName: string }> = [];
  created: Array<{ playerName: string; roomCode?: number | undefined }> = [];
  started: StartGameOptions[] = [];
  private control: Array<(msg: SessionControlMessage) => void> = [];

  constructor(peerId = 'peer-1') {
    this.ready = Promise.resolve(peerId);
  }

  emit(msg: SessionControlMessage): void {
    for (const cb of this.control) cb(msg);
  }

  createRoom(playerName: string, roomCode?: number): void {
    this.created.push({ playerName, roomCode });
  }
  joinRoom(roomCode: number, playerName: string): void {
    this.joined.push({ roomCode, playerName });
  }
  startGame(options?: StartGameOptions): void {
    this.started.push(options ?? {});
  }
  stop(): void {
    this.isClosed = true;
  }
  onControlMessage(cb: (msg: SessionControlMessage) => void): void {
    this.control.push(cb);
  }
  onError(): void {}
  advertise(): void {}
  discover(): void {}
  send(): void {}
  broadcast(): void {}
  onPeerConnected(): void {}
  onPeerDisconnected(): void {}
  onMessage(): void {}
}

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

describe('runDevRoom', () => {
  it('joins the fixed room as a guest once the transport is ready', async () => {
    const transport = new FakeProvider();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    expect(host.setMyPeerId).toHaveBeenCalledWith('peer-1');
    expect(transport.joined).toEqual([{ roomCode: 4242, playerName: 'Dev' }]);
    expect(host.showLobby).toHaveBeenCalledWith(false);
  });

  it('recreates the room at the same code when it does not exist yet', () => {
    const transport = new FakeProvider();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);

    transport.emit({ type: 'room-error', message: 'Room not found' });
    expect(transport.created).toEqual([{ playerName: 'Dev', roomCode: 4242 }]);
    expect(host.setLobbyError).not.toHaveBeenCalled();

    transport.emit({ type: 'room-created', roomCode: 4242 });
    expect(host.showLobby).toHaveBeenCalledWith(true);

    transport.emit({ type: 'room-error', message: 'Relay unavailable' });
    expect(host.setLobbyError).toHaveBeenCalledWith('Relay unavailable');
  });

  it('auto-starts only when enough players are in and this device hosts', async () => {
    const transport = new FakeProvider('peer-1');
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emit({ type: 'lobby-update', players: [{ peerId: 'peer-1', name: 'Dev', isHost: true }] });
    expect(transport.started).toEqual([]);

    transport.emit({
      type: 'lobby-update',
      players: [
        { peerId: 'peer-1', name: 'Dev', isHost: true },
        { peerId: 'peer-2', name: 'Other', isHost: false },
      ],
    });
    expect(transport.started).toEqual([{ gameId: 7, textToSpeechEnabled: false, buzzPenaltyEnabled: true }]);
  });

  it('does not auto-start from a guest device', async () => {
    const transport = new FakeProvider('peer-2');
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emit({
      type: 'lobby-update',
      players: [
        { peerId: 'peer-1', name: 'Host', isHost: true },
        { peerId: 'peer-2', name: 'Dev', isHost: false },
      ],
    });
    expect(host.setLobbyPlayers).toHaveBeenCalledTimes(1);
    expect(transport.started).toEqual([]);
  });

  it('enters the game with its board when the game starts', () => {
    const transport = new FakeProvider();
    const host = makeHost();
    runDevRoom(transport, OPTIONS, host);

    transport.emit({ type: 'game-started', serverPeerId: 'server', board: null });
    expect(host.enterGame).toHaveBeenCalledWith('server', null);
  });

  it('goes quiet and stops its transport once superseded', async () => {
    const transport = new FakeProvider();
    const host = makeHost(false);
    runDevRoom(transport, OPTIONS, host);
    await transport.ready;
    await Promise.resolve();

    transport.emit({ type: 'room-created', roomCode: 4242 });
    expect(transport.isClosed).toBe(true);
    expect(transport.joined).toEqual([]);
    expect(host.showLobby).not.toHaveBeenCalled();
  });
});

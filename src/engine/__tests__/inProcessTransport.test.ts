import { describe, expect, it } from 'vitest';
import { InProcessTransport } from '../inProcessTransport.js';

describe('InProcessTransport', () => {
  it('links two endpoints once, delivers targeted and broadcast messages, and ignores self-links', () => {
    const server = new InProcessTransport('server');
    const host = new InProcessTransport('host-1', 'Alice');
    const guest = new InProcessTransport('guest-1', 'Bob');

    const serverConnections: Array<[string, string | undefined]> = [];
    const hostReceived: Array<[string, string]> = [];
    const guestReceived: Array<[string, string]> = [];

    server.onPeerConnected((id, name) => serverConnections.push([id, name]));
    host.onMessage((from, msg) => hostReceived.push([from, msg]));
    guest.onMessage((from, msg) => guestReceived.push([from, msg]));

    InProcessTransport.link(server, server); // ignored
    InProcessTransport.link(server, host);
    InProcessTransport.link(server, host); // idempotent
    InProcessTransport.link(server, guest);

    expect(serverConnections).toEqual([
      ['host-1', 'Alice'],
      ['guest-1', 'Bob'],
    ]);

    server.send('host-1', 'only-host');
    server.send('missing', 'dropped');
    server.broadcast('everyone');

    expect(hostReceived).toEqual([
      ['server', 'only-host'],
      ['server', 'everyone'],
    ]);
    expect(guestReceived).toEqual([['server', 'everyone']]);
  });

  it('notifies both sides once on unlink and disconnects all peers on stop()', () => {
    const server = new InProcessTransport('server');
    const host = new InProcessTransport('host-1', 'Alice');
    const guest = new InProcessTransport('guest-1', 'Bob');

    const serverDisconnects: string[] = [];
    const hostDisconnects: string[] = [];
    const guestDisconnects: string[] = [];

    server.onPeerDisconnected(id => serverDisconnects.push(id));
    host.onPeerDisconnected(id => hostDisconnects.push(id));
    guest.onPeerDisconnected(id => guestDisconnects.push(id));

    InProcessTransport.link(server, host);
    InProcessTransport.link(server, guest);

    server.stop();
    server.stop(); // idempotent

    expect(serverDisconnects).toEqual(['host-1', 'guest-1']);
    expect(hostDisconnects).toEqual(['server']);
    expect(guestDisconnects).toEqual(['server']);

    // Messages after unlink are silently dropped.
    const afterStop: string[] = [];
    host.onMessage((_from, msg) => afterStop.push(msg));
    server.broadcast('ghost');
    expect(afterStop).toEqual([]);
  });
});

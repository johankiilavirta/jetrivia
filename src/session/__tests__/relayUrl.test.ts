import { afterEach, describe, expect, it, vi } from 'vitest';
import { relaySocketUrl, relayUrls } from '../relayUrl';
import { DEFAULT_RELAY_HOST } from '../relayDefaults';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('relayUrls', () => {
  it('uses the hosted relay as the installed-app default', () => {
    expect(relayUrls(DEFAULT_RELAY_HOST, '8787')).toEqual({
      ws: 'wss://jetrivia.johankiilavirta.com',
      http: 'https://jetrivia.johankiilavirta.com',
    });
  });

  it('builds ws/http URLs from a bare host and port', () => {
    expect(relayUrls('localhost', '8787')).toEqual({
      ws: 'ws://localhost:8787',
      http: 'http://localhost:8787',
    });
  });

  it('omits the port when the port field is blank', () => {
    expect(relayUrls('relay.example.com', '')).toEqual({
      ws: 'ws://relay.example.com',
      http: 'http://relay.example.com',
    });
  });

  it('uses secure schemes for a bare host on an https page', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:' } });
    expect(relayUrls('relay.example.com', '')).toEqual({
      ws: 'wss://relay.example.com',
      http: 'https://relay.example.com',
    });
  });

  it('keeps insecure schemes on an http page', () => {
    vi.stubGlobal('window', { location: { protocol: 'http:' } });
    expect(relayUrls('192.168.1.20', '8787').ws).toBe('ws://192.168.1.20:8787');
  });

  it('takes a full wss:// URL as-is and ignores the port field', () => {
    expect(relayUrls('wss://relay.example.com', '8787')).toEqual({
      ws: 'wss://relay.example.com',
      http: 'https://relay.example.com',
    });
  });

  it('maps an https:// host to wss for the socket', () => {
    expect(relayUrls('https://relay.example.com', '8787').ws).toBe('wss://relay.example.com');
  });

  it('keeps an explicit port embedded in a full URL', () => {
    expect(relayUrls('ws://relay.example.com:9000', '8787')).toEqual({
      ws: 'ws://relay.example.com:9000',
      http: 'http://relay.example.com:9000',
    });
  });

  it('trims whitespace and trailing slashes', () => {
    expect(relayUrls(' wss://relay.example.com/ ', '8787').ws).toBe('wss://relay.example.com');
    expect(relayUrls(' localhost ', ' 8787 ').ws).toBe('ws://localhost:8787');
  });

  it('connects sockets with the protocol version, plus the room when known', () => {
    expect(relaySocketUrl('wss://relay.example.com', '')).toBe('wss://relay.example.com?v=1');
    expect(relaySocketUrl('localhost', '8787', 623)).toBe('ws://localhost:8787?v=1&room=623');
  });
});

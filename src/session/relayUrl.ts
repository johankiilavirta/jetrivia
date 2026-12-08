/** `host` is either a bare hostname (the port is appended, and wss/https are used
 *  on HTTPS pages to avoid mixed-content blocking) or a full URL used as-is. */
export function relayUrls(host: string, port: string, roomCode?: number): { ws: string; http: string } {
  const urls = baseRelayUrls(host, port);
  if (roomCode == null) return urls;
  // Hosted relays shard by room code, so the room must be known at connect time.
  const sep = urls.ws.includes('?') ? '&' : '?';
  return { ...urls, ws: `${urls.ws}${sep}room=${roomCode}` };
}

function baseRelayUrls(host: string, port: string): { ws: string; http: string } {
  const trimmed = host.trim().replace(/\/+$/, '');

  const match = trimmed.match(/^(wss?|https?):\/\/(.+)$/i);
  if (match?.[1] && match[2]) {
    const secure = /^(wss|https)$/i.test(match[1]);
    const rest = match[2];
    return {
      ws: `${secure ? 'wss' : 'ws'}://${rest}`,
      http: `${secure ? 'https' : 'http'}://${rest}`,
    };
  }

  const secure = typeof window !== 'undefined'
    && window.location?.protocol === 'https:';
  const suffix = port.trim() ? `:${port.trim()}` : '';
  return {
    ws: `${secure ? 'wss' : 'ws'}://${trimmed}${suffix}`,
    http: `${secure ? 'https' : 'http'}://${trimmed}${suffix}`,
  };
}

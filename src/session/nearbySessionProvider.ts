import NearbyNetwork from 'nearby-network';
import { LocalSessionProvider, type LocalRole } from './localSessionProvider';
import { NEARBY_ROOM_MAX, NEARBY_ROOM_MIN } from './roomCodes';

export class NearbySessionProvider extends LocalSessionProvider {
  constructor(role: LocalRole) {
    super(role, {
      mode: 'nearby',
      native: NearbyNetwork,
      label: 'Nearby',
      hostPeerId: 'local-host',
      guestPeerId: 'nearby-guest',
      roomCodeMin: NEARBY_ROOM_MIN,
      roomCodeMax: NEARBY_ROOM_MAX,
      browseByRoomCode: false,
      heartbeatMs: 250,
      heartbeatMissedMs: 600,
      heartbeatTimeoutMs: 3000,
    });
  }
}

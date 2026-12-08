import NearbyNetwork from 'nearby-network';
import { LocalSessionProvider, type LocalRole } from './localSessionProvider';
import { NEARBY_ROOM_MAX, NEARBY_ROOM_MIN } from './roomCodes';

/** Local play over Apple's MultipeerConnectivity (peer-to-peer Wi-Fi, local
 *  network, or Bluetooth, chosen by iOS). */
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
      // Unchanged from the original Nearby provider. The 1s timeout is far
      // tighter than Bluetooth's 3s; revisit with device testing.
      heartbeatMs: 500,
      heartbeatMissedMs: 1000,
      heartbeatTimeoutMs: 1000,
    });
  }
}

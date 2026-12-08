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
      // Same liveness timings as Bluetooth: the 3s timeout rides out JS-thread
      // stalls such as the keyboard opening (#64).
      heartbeatMs: 250,
      heartbeatMissedMs: 600,
      heartbeatTimeoutMs: 3000,
    });
  }
}

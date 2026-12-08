import { BluetoothNetwork } from 'nearby-network';
import { LocalSessionProvider, type LocalRole } from './localSessionProvider';
import { BLUETOOTH_ROOM_MAX, BLUETOOTH_ROOM_MIN } from './roomCodes';

/** Local play over CoreBluetooth (BLE); works with Wi-Fi off. */
export class BluetoothSessionProvider extends LocalSessionProvider {
  constructor(role: LocalRole) {
    super(role, {
      mode: 'bluetooth',
      native: BluetoothNetwork,
      label: 'Bluetooth',
      hostPeerId: 'bluetooth-host',
      guestPeerId: 'bluetooth-guest',
      roomCodeMin: BLUETOOTH_ROOM_MIN,
      roomCodeMax: BLUETOOTH_ROOM_MAX,
      browseByRoomCode: true,
      // 250ms beats (~100 bytes each) let the UI gray a silent peer within
      // well under a second. The 3s timeout rides out JS-thread stalls such
      // as the keyboard opening (#64).
      heartbeatMs: 250,
      heartbeatMissedMs: 600,
      heartbeatTimeoutMs: 3000,
    });
  }
}

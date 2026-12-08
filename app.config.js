const DEFAULT_RELAY_HOST = 'wss://je-trivia-relay-johan.fly.dev';

module.exports = {
  name: 'JE Trivia',
  slug: 'je-trivia',
  scheme: 'jetrivia',
  version: '1.0.0',
  orientation: 'landscape',
  icon: './assets/icon.png',
  userInterfaceStyle: 'dark',
  backgroundColor: '#0D0D0D',
  splash: {
    image: './assets/icon.png',
    resizeMode: 'contain',
    backgroundColor: '#0D0D0D',
  },
  ios: {
    supportsTablet: false,
    bundleIdentifier: 'com.johank.jetrivia',
    infoPlist: {
      NSBluetoothAlwaysUsageDescription: 'JE Trivia uses Bluetooth to host and join games with nearby players when Wi-Fi is unavailable.',
      NSLocalNetworkUsageDescription: 'JE Trivia uses your local network to find and join games hosted by nearby players.',
      // iOS 14+ only lets MultipeerConnectivity browse services listed here.
      NSBonjourServices: ['_je-trivia._tcp', '_je-trivia._udp'],
    },
  },
  android: {
    predictiveBackGestureEnabled: false,
  },
  web: {
    favicon: './assets/icon.png',
  },
  plugins: [
    'expo-font',
  ],
  extra: {
    eas: {
      projectId: 'f380b3c9-8e1e-4d18-a86e-739a8a553ceb',
    },
    network: !!process.env.EXPO_PUBLIC_NETWORK,
    enableOnline: process.env.EXPO_PUBLIC_ENABLE_ONLINE === '1',
    relayHost: process.env.EXPO_PUBLIC_RELAY_HOST ?? DEFAULT_RELAY_HOST,
    room: process.env.EXPO_PUBLIC_ROOM,
    players: process.env.EXPO_PUBLIC_PLAYERS,
    game: process.env.EXPO_PUBLIC_GAME,
    uiLab: !!process.env.EXPO_PUBLIC_UI_LAB,
    uiLabScreen: process.env.EXPO_PUBLIC_UI_LAB_SCREEN ?? 'board',
  },
};

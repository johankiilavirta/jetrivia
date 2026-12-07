<p align="center">
  <img src="docs/media/icon.png" width="88" alt="App icon">
</p>

<h1 align="center">Jeopardy! App</h1>

<p align="center">
  Two phones, one game, no Wi-Fi needed: built to play on trains and planes over Bluetooth.<br>
  <a href="https://johankiilavirta.com/jeopardy/"><b>▶ Live demo</b></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/iOS-000000?logo=apple&logoColor=white" alt="iOS">
  <img src="https://img.shields.io/badge/React_Native-20232A?logo=react&logoColor=61DAFB" alt="React Native">
  <img src="https://img.shields.io/badge/Expo-000020?logo=expo&logoColor=white" alt="Expo">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Swift-F05138?logo=swift&logoColor=white" alt="Swift">
</p>

<p align="center">
  <img src="docs/media/demo.webp" width="100%" alt="Two phones pair with a room code, swipe up to start, buzz in and answer a clue; then both players wager and answer Final Wager and see the game-over stats">
</p>

## What it does

Pair two phones with a room code, then play a full game: board, buzz-in race, typed answers, host judging, and Final Wager. Play works fully offline over Bluetooth and Apple Multipeer Connectivity, or online through a small WebSocket relay. Load your own question files to play any of 41 seasons of real games.

## Status

Finished and played on real iPhones through TestFlight. It stays off the App Store until it has an original default question bank.

## Run it

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real device
npm test
```

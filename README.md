# Jeopardy! App

iPhone/web app for Jeopardy-inspired trivia games through local Bluetooth or through the internet.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/demo-dark.webp">
  <img src="docs/media/demo-light.webp" alt="Two phones pair, buzz in and answer a clue, then play Final Wager to the game-over stats">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/features-dark.png">
  <img src="docs/media/features-light.png" alt="Features: play nearby over Bluetooth or Apple Multipeer Connectivity with no Wi-Fi, or over the internet. Fair buzzer with no network penalty, early-buzz lockout and reaction times. Automatic reconnection and host failover for peer-to-peer Bluetooth games. Undo and redo every game action by swiping right and left. Upload your own question bank as JSON; one original game is built in. Clues read aloud with text-to-speech, with the buzzer opening when the reading ends. Local match history with charts of score over time.">
</picture>

React Native · Expo · TypeScript · Swift · 330+ tests · [Question file format](docs/QUESTION_FILES.md)

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real iPhone
```

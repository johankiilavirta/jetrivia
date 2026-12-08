# JE Trivia

Play Jeopardy-inspired trivia with a friend on two iPhones, from the first buzz to the final wager.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/demo-dark.webp">
  <img src="docs/media/demo-light.webp" alt="Gameplay on two iPhones">
</picture>

## Features

- Play nearby over Bluetooth or Apple Multipeer Connectivity, fully offline. Online play is optional at build time.
- The buzzer uses reaction times to account for network delay. Turn on the early-buzz penalty to briefly lock out anyone who buzzes too soon.
- Bluetooth games reconnect automatically if a player drops out.
- Undo or redo any move to fix a mistake.
- [Upload your own games as JSON](docs/QUESTION_FILES.md).
- Revisit matches saved on your phone, see how scores changed during each game, and track your wins and losses.

## How to play

JE Trivia is in review for release on the App Store. You can also play in your browser at [jetrivia.johankiilavirta.com](https://jetrivia.johankiilavirta.com).

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real iPhone
```

# Jeopardy! App

iPhone/web app for Jeopardy-inspired trivia games through local Bluetooth or through the internet.

![Two phones pair, buzz in and answer a clue, then play Final Wager to the game-over stats](docs/media/demo.webp)

- **Play nearby or online:** phones connect directly over Bluetooth or Apple Multipeer Connectivity with no Wi-Fi, or over the internet from anywhere
- **Automatic reconnection and host failover** for peer-to-peer Bluetooth games
- **Fair buzzer with no network penalty:** on local connections the fastest tap wins, whichever phone is hosting. Buzzing early locks you out briefly, and each buzz shows its reaction time
- **Every game action can be undone and redone** by swiping right and left
- **Upload your own question bank** as JSON ([format](QUESTION_FILES.md)); one original game is built in
- **Clues can be read aloud** with text-to-speech, and the buzzer opens when the reading ends
- **Local match history** with charts of score over time

React Native · Expo · TypeScript · Swift · 330+ tests

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real iPhone
```

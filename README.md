# Jeopardy! App

iPhone/web app for Jeopardy-inspired trivia games through local Bluetooth or through the internet.

![Two phones pair, buzz in and answer a clue, then play Final Wager to the game-over stats](docs/media/demo.webp)

- **Play nearby or online:** phones connect directly over Bluetooth or Apple Multipeer Connectivity with no Wi-Fi, or over the internet from anywhere
- **Automatic reconnection and host failover** for peer-to-peer Bluetooth games
- **Fair buzzer:** the fastest tap wins no matter whose phone is hosting or how laggy the connection is. Buzzing early locks you out briefly, and each buzz shows its reaction time
- **Swipe to undo/redo** any judging call
- **Upload your own question bank** as JSON ([format](QUESTION_FILES.md)); one original game is built in
- **Clues read aloud** with text-to-speech
- **Local match history** with score charts

React Native · Expo · TypeScript · Swift · 330+ tests

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real iPhone
```

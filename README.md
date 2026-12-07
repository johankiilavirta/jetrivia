# Jeopardy! App

iPhone/web app for Jeopardy-inspired trivia games through local Bluetooth or through the internet.

![Two phones pair, buzz in and answer a clue, then play Final Wager to the game-over stats](docs/media/demo.webp)

- **Bluetooth, Apple Multipeer Connectivity or internet:** the game engine is abstracted from the network layer
- **Automatic reconnection and host failover:** if the host phone drops offline, the other phone takes over the game
- **Fair buzzing:** each phone times its own buzz, so network lag and being the host don't decide who wins
- **Early-buzz penalty and reaction times**, like the lockout on the show
- **Upload your own question bank** as JSON ([format](QUESTION_FILES.md)); one original game is built in
- **Final Wager** with wager limits enforced as you type
- **Swipe to undo/redo** judging
- **Clues read aloud** with text-to-speech
- **Local match history** with score charts

React Native · Expo · TypeScript · Swift · 330+ tests

```sh
npm install
npx expo run:ios --device   # Bluetooth needs a real iPhone
```

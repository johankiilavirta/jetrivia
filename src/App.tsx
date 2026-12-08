import { Anton_400Regular } from '@expo-google-fonts/anton';
import { Oswald_500Medium, Oswald_700Bold } from '@expo-google-fonts/oswald';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, AppState, Easing, Platform, StyleSheet, View } from 'react-native';
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from 'react-native-safe-area-context';
import { relayUrls } from './session/relayUrl';
import { connectionModeForRoomCode } from './session/roomCodes';
import type { SessionMode } from './session/sessionProvider';
import { hostableConnectionModes, isConnectionModeAvailable } from './ui/connectionModes';
import {
  DEV_GAME,
  DEV_PLAYERS,
  DEV_ROOM,
  ONLINE_PLAY_ENABLED,
  PERSISTENCE_ENABLED,
  UI_LAB,
  UI_LAB_SCREEN,
  connectionTimeoutMessage,
  createSessionProvider,
  parseBuzzerDelay,
} from './session/appConfig';
import { SessionController } from './session/sessionController';
import {
  clearSession,
  clearSnapshot,
  loadSession,
  loadSnapshot,
  saveInitialSnapshot,
  saveSession,
  saveSnapshotBoard,
  saveSnapshotState,
  type SavedSnapshot,
} from './session/sessionStore';
import {
  isOngoingMatch,
  loadMatchHistory,
  matchBelongsToPlayer,
  recordMatch,
  recordOngoingMatch,
  type MatchResult,
} from './session/matchHistory';
import { AppPreferencesProvider, useAppPreferencesState } from './ui/preferences/AppPreferencesContext';
import { DemoHarness } from './ui/demo/DemoHarness';
import { NetworkedGame } from './ui/networked/NetworkedGame';
import { MainMenuScreen } from './ui/screens/MainMenuScreen';
import type { CellRect } from './ui/components/BoardCell';
import { JoinGameScreen } from './ui/screens/JoinGameScreen';
import { LobbyScreen } from './ui/screens/LobbyScreen';
import { ReconnectingScreen } from './ui/screens/ReconnectingScreen';
import { MatchHistoryScreen } from './ui/screens/MatchHistoryScreen';
import { colors } from './ui/theme/tokens';

const IS_WEB = Platform.OS === 'web';

/** Transports a host can switch between in the lobby. */
const HOSTABLE_CONNECTION_MODES = hostableConnectionModes(ONLINE_PLAY_ENABLED, IS_WEB);

export default function App() {
  const [fontsLoaded] = useFonts({
    Anton_400Regular,
    Oswald_500Medium,
    Oswald_700Bold,
  });

  const [gameId, setGameId] = useState('');
  const [buzzerDelay, setBuzzerDelay] = useState('-1');
  const [buzzPenaltyEnabled, setBuzzPenaltyEnabled] = useState(false);
  const [joinSourceRect, setJoinSourceRect] = useState<CellRect | null>(null);
  const [recentMatches, setRecentMatches] = useState<MatchResult[]>([]);
  const [matchHistoryLoaded, setMatchHistoryLoaded] = useState(false);

  const handleQuestionLibraryImported = useCallback(() => setGameId(''), []);
  const preferences = useAppPreferencesState({
    onQuestionLibraryImported: handleQuestionLibraryImported,
  });
  const {
    playerName,
    connectionMode,
    setConnectionMode,
    relayHost,
    relayPort,
    textToSpeechEnabled,
  } = preferences;

  const controllerRef = useRef<SessionController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new SessionController({
      createProvider: createSessionProvider,
      buildRelayWsUrl: (host, port) => relayUrls(host, port).ws,
      connectionTimeoutMessage,
      persistence: {
        enabled: PERSISTENCE_ENABLED,
        saveSession,
        clearSession,
        saveInitialSnapshot,
        saveSnapshotState,
        saveSnapshotBoard,
        clearSnapshot,
        loadSnapshot,
        recordMatch,
        recordOngoingMatch,
      },
      onWarn: (message) => console.warn(message),
    });
  }
  const controller = controllerRef.current;
  const sessionState = useSyncExternalStore(controller.subscribeState, controller.getState);

  const devAutoStartedRef = useRef(false);
  // Black overlay driven from 0 (transparent) to 1 (opaque) for screen transitions.
  const transitionAnim = useRef(new Animated.Value(0)).current;
  const transitionHeldRef = useRef(false);
  // Set alongside a destination screen update. The effect below runs only
  // after React has committed that destination, so fading the cover back out
  // can never reveal the outgoing screen.
  const transitionRevealAfterCommitRef = useRef(false);

  /** Fade to black and keep the destination covered until its room payload
   * arrives. This lets the join screen remain visible during the handoff. */
  const fadeToBlackAndHold = useCallback((action: () => void) => {
    transitionHeldRef.current = true;
    Animated.timing(transitionAnim, {
      toValue: 1,
      duration: 200,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) action();
    });
  }, [transitionAnim]);

  useEffect(() => {
    void loadMatchHistory().then(matches => {
      setRecentMatches(matches);
      setMatchHistoryLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!transitionRevealAfterCommitRef.current) return;
    transitionRevealAfterCommitRef.current = false;
    Animated.timing(transitionAnim, {
      toValue: 0,
      duration: 320,
      easing: Easing.out(Easing.ease),
      useNativeDriver: true,
    }).start();
  }, [sessionState.screen, transitionAnim]);

  // Subscribe to session lifecycle side-effects (fade reveals, join handoff,
  // kick/leave requests, and match history updates).
  useEffect(() => {
    const unsubscribe = controller.subscribe((event) => {
      switch (event.type) {
        case 'room-created':
          if (!event.keepGameMounted && transitionHeldRef.current) {
            transitionHeldRef.current = false;
            transitionRevealAfterCommitRef.current = true;
          }
          break;
        case 'join-lobby-ready':
          // A room response is the first proof that this code is real and
          // joinable. Only now cover the join screen and hand off.
          fadeToBlackAndHold(() => {
            transitionHeldRef.current = false;
            transitionRevealAfterCommitRef.current = true;
            controller.enterJoinedLobby(event.roomCode);
          });
          break;
        case 'connect-failed':
          if (transitionHeldRef.current) {
            transitionHeldRef.current = false;
            transitionAnim.setValue(0);
          }
          break;
        case 'leave-requested':
          controller.leave();
          break;
        case 'matches-updated':
          setRecentMatches(event.matches);
          break;
        case 'state-changed':
          break;
      }
    });
    return () => {
      unsubscribe();
      controller.cancelReconnect();
      controller.disconnect();
    };
  }, [controller, fadeToBlackAndHold, transitionAnim]);

  // Keep the controller's default TTS setting in sync so host failovers
  // triggered after a cold relaunch still honor the user's preference.
  useEffect(() => {
    controller.setTextToSpeechEnabled(textToSpeechEnabled);
  }, [controller, textToSpeechEnabled]);

  // Dev shortcut: auto-create or join room
  useEffect(() => {
    const devRoom = DEV_ROOM;
    if (devRoom == null || devAutoStartedRef.current) return;
    devAutoStartedRef.current = true;
    controller.connectDevRoom({
      roomCode: devRoom,
      playerName,
      relayHost,
      relayPort,
      devPlayers: DEV_PLAYERS,
      devGame: DEV_GAME,
      textToSpeechEnabled,
      buzzPenaltyEnabled,
    });
  }, [buzzPenaltyEnabled, controller, playerName, relayHost, relayPort, textToSpeechEnabled]);

  // On launch: offer RESUME GAME if an unfinished snapshot exists, and
  // auto-rejoin a still-live session (straight past the menu).
  useEffect(() => {
    if (!PERSISTENCE_ENABLED || UI_LAB) return;
    let stale = false;
    void (async () => {
      const [session, snapshot] = await Promise.all([
        loadSession(),
        loadSnapshot(),
      ]);
      if (stale) return;
      controller.setResumeAvailable(!!snapshot);
      // Relaunch: our snapshot is stale, so join-first rather than
      // insta-promoting a candidate that could clobber the live game.
      if (session && isConnectionModeAvailable(session.mode, ONLINE_PLAY_ENABLED, IS_WEB)) {
        controller.reconnectReturningGuest(session);
      }
    })();
    return () => { stale = true; };
  }, [controller]);

  // Wake-up awareness: iOS freezes JS while the app is backgrounded, so the
  // socket dies silently. On return to the foreground, if we're mid-game on
  // a dead socket, start rejoining immediately.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (status) => {
      if (status !== 'active') return;
      controller.handleForegroundResume();
    });
    return () => sub.remove();
  }, [controller]);

  const handleLobbyFadeOutDone = useCallback(() => {
    controller.completeLobbyFadeOut();
  }, [controller]);

  const handleNewGame = useCallback(() => {
    fadeToBlackAndHold(() => {
      controller.connect('create', {
        mode: connectionMode,
        playerName,
        relayHost,
        relayPort,
        textToSpeechEnabled,
      });
    });
  }, [connectionMode, controller, fadeToBlackAndHold, playerName, relayHost, relayPort, textToSpeechEnabled]);

  const handleResumeMatch = useCallback((match: MatchResult) => {
    if (!match.state || !isOngoingMatch(match)) return;
    const matchInstanceId =
      match.matchInstanceId ??
      match.id.replace(/\|(ongoing|completed)$/, '');
    const snapshot: SavedSnapshot = {
      state: match.state,
      board: match.board ?? null,
      mode: match.mode ?? connectionMode,
      matchInstanceId,
      matchStartedAt: match.startedAt ?? Date.now(),
      savedAt: match.updatedAt ?? Date.now(),
    };
    // Keep the lobby's game picker truthful. The board below is still the
    // authority for the restore, so this works even when the local library is
    // absent or ordered differently.
    setGameId(match.board ? String(match.board.gameNumber) : '');
    // The room-created handler owns the single reveal animation. Finish the
    // black fade before changing screens so the lobby handoff cannot race a
    // second fade animation and flash NEW GAME underneath it.
    transitionHeldRef.current = true;
    transitionAnim.stopAnimation();
    Animated.timing(transitionAnim, {
      toValue: 1,
      duration: 300,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        controller.connect('create', {
          mode: snapshot.mode,
          playerName,
          relayHost,
          relayPort,
          textToSpeechEnabled,
          resume: snapshot,
        });
      }
    });
  }, [connectionMode, controller, playerName, relayHost, relayPort, textToSpeechEnabled, transitionAnim]);

  const handleJoinNav = useCallback((sourceRect?: CellRect) => {
    setJoinSourceRect(sourceRect ?? null);
    controller.openJoinScreen();
  }, [controller]);

  const cancelJoinAttempt = useCallback(() => {
    transitionHeldRef.current = false;
    transitionAnim.setValue(0);
    controller.cancelJoinAttempt();
  }, [controller, transitionAnim]);

  // The room code alone picks the transport for joining (see roomCodes.ts).
  const handleJoinSubmit = useCallback((code: number) => {
    const roomMode = connectionModeForRoomCode(code);
    if (!roomMode) {
      controller.setJoinError(IS_WEB ? 'Enter an online room code from 500 to 999' : 'Enter a room code from 100 to 999');
      return;
    }
    if (IS_WEB && roomMode !== 'online') {
      controller.setJoinError('Bluetooth and Wi-Fi rooms require the iOS app. Enter an online code (500–999).');
      return;
    }
    if (!ONLINE_PLAY_ENABLED && roomMode === 'online') {
      controller.setJoinError('Online rooms are not available in this release');
      return;
    }
    controller.setJoinError(null);
    controller.setJoinSearching(true);
    controller.connect({ join: code }, {
      mode: roomMode,
      playerName,
      relayHost,
      relayPort,
      textToSpeechEnabled,
      timeoutMs: 8000,
    });
  }, [controller, playerName, relayHost, relayPort, textToSpeechEnabled]);

  // Hosts pick the transport in the lobby while they are alone in it. The
  // choice is remembered for the next room they create.
  const handleConnectionModeChange = useCallback((mode: SessionMode) => {
    if (!controller.canChangeLobbyTransport() || !HOSTABLE_CONNECTION_MODES.includes(mode)) return;
    setConnectionMode(mode);
    controller.changeLobbyTransport({
      mode,
      playerName,
      relayHost,
      relayPort,
      textToSpeechEnabled,
    });
  }, [controller, playerName, relayHost, relayPort, setConnectionMode, textToSpeechEnabled]);

  const handleHistory = useCallback(() => {
    transitionAnim.stopAnimation();
    Animated.timing(transitionAnim, {
      toValue: 1,
      duration: 200,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      transitionRevealAfterCommitRef.current = true;
      controller.setScreen({ type: 'history' });
    });
  }, [controller, transitionAnim]);

  const handleHistoryBack = useCallback(() => {
    transitionAnim.stopAnimation();
    Animated.timing(transitionAnim, {
      toValue: 1,
      duration: 200,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      transitionRevealAfterCommitRef.current = true;
      controller.setScreen({ type: 'menu' });
    });
  }, [controller, transitionAnim]);

  const handleLeave = useCallback(() => {
    controller.leave();
  }, [controller]);

  /** Lobby swipe-to-leave: fade to black, tear down session, fade back in. */
  const handleLobbyLeaveWithFade = useCallback(() => {
    Animated.timing(transitionAnim, {
      toValue: 1,
      duration: 200,
      useNativeDriver: true,
    }).start(() => {
      handleLeave();
      Animated.timing(transitionAnim, {
        toValue: 0,
        duration: 320,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }).start();
    });
  }, [handleLeave, transitionAnim]);

  const handleStartGame = useCallback(() => {
    const delay = parseBuzzerDelay(buzzerDelay);
    const parsedId = gameId === '' ? null : Number(gameId);
    const id = parsedId != null && Number.isInteger(parsedId) && parsedId >= 0 ? parsedId : null;
    controller.startGame({
      gameId: id,
      buzzerDelay: delay,
      textToSpeechEnabled,
      buzzPenaltyEnabled,
    });
  }, [buzzPenaltyEnabled, buzzerDelay, controller, gameId, textToSpeechEnabled]);

  const handleKickPlayer = useCallback((peerId: string) => {
    controller.kickLobbyPlayer(peerId);
  }, [controller]);

  const handleKickPlayerInGame = useCallback(() => {
    controller.kickRemotePlayerInGame();
  }, [controller]);

  const handleOverlayNewGame = useCallback(() => {
    fadeToBlackAndHold(() => {
      controller.connect('create', {
        mode: connectionMode,
        playerName,
        relayHost,
        relayPort,
        textToSpeechEnabled,
      });
    });
  }, [connectionMode, controller, fadeToBlackAndHold, playerName, relayHost, relayPort, textToSpeechEnabled]);

  const handleOverlayJoinGame = useCallback((sourceRect?: CellRect) => {
    setJoinSourceRect(sourceRect ?? null);
    controller.abandonToJoinScreen();
  }, [controller]);

  function renderScreen() {
    if (UI_LAB) {
      return <DemoHarness initialScreen={UI_LAB_SCREEN} />;
    }

    const { screen } = sessionState;
    switch (screen.type) {
      case 'menu':
        return (
          <MainMenuScreen
            onNewGame={handleNewGame}
            onJoinGame={handleJoinNav}
            onHistory={handleHistory}
          />
        );
      case 'reconnecting':
        return (
          <ReconnectingScreen
            roomCode={screen.roomCode}
            onCancel={handleLeave}
          />
        );
      case 'join':
        return (
          <View style={styles.screenStack}>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <MainMenuScreen
                onNewGame={handleNewGame}
                onJoinGame={handleJoinNav}
                onHistory={handleHistory}
              />
            </View>
            <View style={StyleSheet.absoluteFill}>
              <JoinGameScreen
                sourceRect={joinSourceRect}
                onSubmit={handleJoinSubmit}
                onCodeChange={cancelJoinAttempt}
                onBack={() => {
                  cancelJoinAttempt();
                  controller.setScreen({ type: 'menu' });
                }}
                error={sessionState.joinError}
                searching={sessionState.joinSearching}
              />
            </View>
          </View>
        );
      case 'lobby':
        return (
          <LobbyScreen
            roomCode={screen.roomCode}
            players={sessionState.lobbyPlayers}
            isHost={screen.isHost}
            onStart={handleStartGame}
            onLeave={handleLobbyLeaveWithFade}
            onNewGame={handleOverlayNewGame}
            onJoinGame={handleOverlayJoinGame}
            sessionMode={sessionState.transport?.mode}
            connectionModes={HOSTABLE_CONNECTION_MODES}
            onConnectionModeChange={handleConnectionModeChange}
            gameId={gameId}
            onGameIdChange={setGameId}
            resumeBoard={sessionState.pendingResumeBoard}
            buzzerDelay={buzzerDelay}
            onBuzzerDelayChange={setBuzzerDelay}
            buzzPenaltyEnabled={buzzPenaltyEnabled}
            onBuzzPenaltyChange={setBuzzPenaltyEnabled}
            onKickPlayer={handleKickPlayer}
            error={sessionState.lobbyError}
            fadeOut={sessionState.lobbyFadingOut}
            onFadeOutDone={handleLobbyFadeOutDone}
          />
        );
      case 'game':
        return sessionState.transport ? (
          <NetworkedGame
            transport={sessionState.transport}
            serverPeerId={screen.serverPeerId}
            initialState={sessionState.gameSnapshot}
            boardData={sessionState.boardData}
            peerConnectionStatus={sessionState.peerConnectionStatus}
            localIsHost={sessionState.session?.isHost ?? false}
            localRecovery={sessionState.localRecovery}
            roomCode={screen.roomCode}
            onLeave={handleLeave}
            onKickPlayer={
              sessionState.transport.kickRemotePlayer
                ? handleKickPlayerInGame
                : undefined
            }
            onNewGame={handleOverlayNewGame}
            onJoinGame={handleOverlayJoinGame}
            onBoardVisible={() => controller.sendClientScreenReady(screen.serverPeerId)}
            isResume={screen.isResume}
            recentMatches={recentMatches.filter(match => matchBelongsToPlayer(match, playerName))}
            sessionMode={sessionState.transport.mode}
          />
        ) : null;
      case 'history':
        return (
          <MatchHistoryScreen
            matches={recentMatches}
            playerName={playerName}
            historyReady={matchHistoryLoaded}
            onBack={handleHistoryBack}
            onResumeMatch={handleResumeMatch}
          />
        );
    }
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <AppPreferencesProvider value={preferences}>
        <StatusBar style="light" />
        {fontsLoaded ? (
          <SafeAreaView style={styles.root}>
            {renderScreen()}
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, styles.transitionOverlay, { opacity: transitionAnim }]}
            />
          </SafeAreaView>
        ) : (
          <View style={styles.root} />
        )}
      </AppPreferencesProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  screenStack: {
    flex: 1,
    backgroundColor: colors.background,
  },
  transitionOverlay: {
    backgroundColor: colors.background,
  },
});

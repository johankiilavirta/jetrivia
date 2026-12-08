import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { GameData } from '../../data/gameLoader';
import type { SessionMode } from '../../session/sessionProvider';
import { nextConnectionMode } from '../connectionModes';
import { useWebNavigationKeys } from '../hooks/useWebNavigationKeys';
import { useAppPreferences } from '../preferences/AppPreferencesContext';
import { colors, type as typeTokens } from '../theme/tokens';
import { ConnectionModeButton } from '../components/lobby/ConnectionModeButton';
import { LobbyBoardBackdrop } from '../components/lobby/LobbyBoardBackdrop';
import { LobbySettingsPanel, type LobbySettingsPanelHandle } from '../components/lobby/LobbySettingsPanel';
import { LobbySlotBug, type LobbyPlayer } from '../components/lobby/LobbySlotBug';
import { useLobbyGameInfo } from '../components/lobby/useLobbyGameInfo';
import { useLobbyReveal } from '../components/lobby/useLobbyReveal';

export type { LobbyPlayer };

interface LobbyScreenProps {
  roomCode: number;
  players: LobbyPlayer[];
  isHost: boolean;
  onStart: () => void;
  onLeave: () => void;
  onNewGame?: () => void;
  onJoinGame?: () => void;
  /** Local sessions preview from the bundled archive; online uses the relay. */
  sessionMode?: SessionMode | undefined;
  /** Transports the host may switch between while alone in the room. */
  connectionModes?: readonly SessionMode[];
  onConnectionModeChange?: (mode: SessionMode) => void;
  gameId?: string;
  onGameIdChange?: (id: string) => void;
  /** A match-history restore supplies its board directly, even if this device
   * has not imported the original question library. */
  resumeBoard?: GameData | null;
  buzzerDelay?: string;
  onBuzzerDelayChange?: (delay: string) => void;
  /** Lock an early buzzer out for 250ms. Default off. */
  buzzPenaltyEnabled?: boolean;
  onBuzzPenaltyChange?: (enabled: boolean) => void;
  /** Host calls this to remove a player from the lobby. */
  onKickPlayer?: (peerId: string) => void;
  error?: string | null;
  /** The game is ready to mount — fade the lobby out, then hand off. */
  fadeOut?: boolean;
  onFadeOutDone?: () => void;
}

const MAX_PLAYERS = 2;
const EXIT_COMMIT_DISTANCE = 100;
const EXIT_COMMIT_VELOCITY = 0.5;
const START_COMMIT_DISTANCE = 90;
const START_COMMIT_VELOCITY = 0.5;

// ─── Main lobby screen ─────────────────────────────────────────────────────

export function LobbyScreen(props: LobbyScreenProps) {
  const { onStart, onLeave } = props;
  const prefs = useAppPreferences();
  const canStart = props.isHost && props.players.length >= MAX_PLAYERS;
  // Switching re-creates the room, so only a host with no guest may do it.
  const { sessionMode, connectionModes, onConnectionModeChange } = props;
  const canChangeConnection =
    props.isHost &&
    !props.fadeOut &&
    !props.players.some(player => !player.isHost) &&
    sessionMode != null &&
    onConnectionModeChange != null &&
    (connectionModes?.length ?? 0) > 1;
  const cycleConnectionMode = useCallback(() => {
    if (!sessionMode || !connectionModes) return;
    onConnectionModeChange?.(nextConnectionMode(sessionMode, connectionModes));
  }, [connectionModes, onConnectionModeChange, sessionMode]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const settingsPanelRef = useRef<LobbySettingsPanelHandle | null>(null);

  const {
    fallbackGameId,
    getCachedGameInfo,
    round1Categories,
    round2Categories,
    airDate,
    seasonNumber,
    gameInfoStatus,
    realBoard,
    lobbyBoard,
  } = useLobbyGameInfo({
    isHost: props.isHost,
    gameId: props.gameId,
    onGameIdChange: props.onGameIdChange,
    resumeBoard: props.resumeBoard,
    sessionMode: props.sessionMode,
    relayHost: prefs.relayHost,
    relayPort: prefs.relayPort,
    visibleCategories: prefs.visibleCategories,
  });

  const {
    codeVisible,
    categoriesVisible,
    codeLabelText,
    codeLabelOpacity,
    contentOpacity,
  } = useLobbyReveal({
    roomCode: props.roomCode,
    canStart,
    sessionMode: props.sessionMode,
    realBoard,
    fadeOut: props.fadeOut,
    onFadeOutDone: props.onFadeOutDone,
  });

  const pageX = useRef(new Animated.Value(0)).current;
  const startDragY = useRef(new Animated.Value(0)).current;
  const gestureAxisRef = useRef<'horizontal' | 'vertical' | null>(null);
  const dragXRef = useRef(0);
  const dragYRef = useRef(0);
  const leavingRef = useRef(false);
  const startRequestedRef = useRef(false);

  // ── Sorted player slots (host always first) ───────────────────────────────

  const sortedSlots = useMemo((): (LobbyPlayer | null)[] => {
    const hostPlayer = props.players.find(p => p.isHost)
      // Pre-populate with local name so the bug never shows WAITING→name flash.
      ?? (props.isHost && prefs.playerName
        ? { peerId: 'local-host', name: prefs.playerName, isHost: true }
        : null);
    const guestPlayer = props.players.find(p => !p.isHost) ?? null;
    return [hostPlayer, guestPlayer];
  }, [props.players, props.isHost, prefs.playerName]);

  // ── Gesture handling ──────────────────────────────────────────────────────

  const returnGestureToRest = useCallback(() => {
    gestureAxisRef.current = null;
    dragXRef.current = 0;
    dragYRef.current = 0;
    Animated.spring(pageX, {
      toValue: 0,
      speed: 18,
      bounciness: 3,
      useNativeDriver: true,
    }).start();
    Animated.spring(startDragY, {
      toValue: 0,
      speed: 18,
      bounciness: 3,
      useNativeDriver: true,
    }).start();
  }, [pageX, startDragY]);

  const leaveLobby = useCallback(() => {
    if (leavingRef.current || startRequestedRef.current) return;
    leavingRef.current = true;
    // Page stays put; parent fades to black then transitions to menu.
    onLeave();
  }, [onLeave]);

  const requestStart = useCallback(() => {
    if (!canStart || startRequestedRef.current) return;
    startRequestedRef.current = true;
    onStart();
    setTimeout(() => {
      startRequestedRef.current = false;
    }, 1000);
  }, [canStart, onStart]);

  useWebNavigationKeys(showAdvanced || props.fadeOut ? null : {
    left: leaveLobby,
    right: leaveLobby,
    up: canStart ? requestStart : null,
    enter: canStart ? requestStart : null,
  });

  const lobbyPanResponder = PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) => {
      if (showAdvanced || leavingRef.current || startRequestedRef.current) return false;
      const horizontal =
        Math.abs(gesture.dx) > 12 &&
        Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.35;
      const verticalStart =
        canStart &&
        gesture.dy < -12 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.35;
      return horizontal || verticalStart;
    },
    onPanResponderGrant: () => {
      gestureAxisRef.current = null;
      dragXRef.current = 0;
      dragYRef.current = 0;
    },
    onPanResponderMove: (_event, gesture) => {
      if (!gestureAxisRef.current) {
        gestureAxisRef.current =
          Math.abs(gesture.dx) > Math.abs(gesture.dy) ? 'horizontal' : 'vertical';
      }
      if (gestureAxisRef.current === 'horizontal') {
        const sign = gesture.dx < 0 ? -1 : 1;
        const distance = Math.abs(gesture.dx);
        const resisted =
          distance <= EXIT_COMMIT_DISTANCE
            ? distance
            : EXIT_COMMIT_DISTANCE + (distance - EXIT_COMMIT_DISTANCE) * 0.18;
        dragXRef.current = sign * resisted;
        pageX.setValue(sign * resisted);
        return;
      }
      const distance = Math.abs(Math.min(0, gesture.dy));
      const resisted =
        distance <= START_COMMIT_DISTANCE
          ? distance
          : START_COMMIT_DISTANCE + (distance - START_COMMIT_DISTANCE) * 0.18;
      dragYRef.current = -resisted;
      startDragY.setValue(-resisted);
    },
    onPanResponderRelease: (_event, gesture) => {
      if (gestureAxisRef.current === 'horizontal') {
        const committed =
          Math.abs(dragXRef.current) >= EXIT_COMMIT_DISTANCE ||
          (
            Math.abs(dragXRef.current) >= 45 &&
            Math.abs(gesture.vx) >= EXIT_COMMIT_VELOCITY
          );
        if (committed) {
          leaveLobby();
          return;
        }
      } else if (gestureAxisRef.current === 'vertical') {
        const committed =
          -dragYRef.current >= START_COMMIT_DISTANCE ||
          (-dragYRef.current >= 40 && -gesture.vy >= START_COMMIT_VELOCITY);
        if (committed) requestStart();
      }
      returnGestureToRest();
    },
    onPanResponderTerminate: returnGestureToRest,
  });

  // ── Render ────────────────────────────────────────────────────────────────

  // Chevron icons — mirror JoinGameScreen exactly:
  // drag LEFT  → right-side ">" icon slides in from the right
  // drag RIGHT → left-side  "<" icon slides in from the left
  const dragLeftChevronOpacity = pageX.interpolate({
    inputRange: [-EXIT_COMMIT_DISTANCE, -20, 0],
    outputRange: [1, 0.4, 0],
    extrapolate: 'clamp',
  });
  const dragLeftChevronTranslateX = pageX.interpolate({
    inputRange: [-EXIT_COMMIT_DISTANCE, 0],
    outputRange: [0, 68],
    extrapolate: 'clamp',
  });
  const dragRightChevronOpacity = pageX.interpolate({
    inputRange: [0, 20, EXIT_COMMIT_DISTANCE],
    outputRange: [0, 0.4, 1],
    extrapolate: 'clamp',
  });
  const dragRightChevronTranslateX = pageX.interpolate({
    inputRange: [0, EXIT_COMMIT_DISTANCE],
    outputRange: [-68, 0],
    extrapolate: 'clamp',
  });

  // ── Start pill interpolations (mirrors horizontal chevrons off pageX) ───
  const startPillOpacity = startDragY.interpolate({
    inputRange: [-START_COMMIT_DISTANCE, -20, 0],
    outputRange: [1, 0.4, 0],
    extrapolate: 'clamp',
  });
  const startPillTranslateY = startDragY.interpolate({
    inputRange: [-START_COMMIT_DISTANCE, 0],
    outputRange: [0, 68],
    extrapolate: 'clamp',
  });
  const gameStartCoverOpacity = contentOpacity.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.root} {...lobbyPanResponder.panHandlers}>
      <Animated.View style={styles.page}>
        <LobbyBoardBackdrop
          lobbyBoard={lobbyBoard}
          realBoard={realBoard}
          categoriesVisible={categoriesVisible}
          round1Categories={round1Categories}
          round2Categories={round2Categories}
        />

        {/* 3. Interactive content layer */}
        <Animated.View style={[StyleSheet.absoluteFill, styles.contentLayer]}>
          {/* Bottom section: lobby code above, player bugs at the very bottom */}
          <View style={styles.bottomSection}>
            <View>
              <Animated.View style={[styles.codeBlock, { opacity: codeVisible }]}>
                <Text style={styles.codeValue} allowFontScaling={false}>
                  {props.roomCode > 0 ? props.roomCode : ''}
                </Text>
                <Animated.Text style={[styles.codeLabel, { opacity: codeLabelOpacity }]} allowFontScaling={false} numberOfLines={1}>
                  {codeLabelText}
                </Animated.Text>
              </Animated.View>

              {/* Transport icon, right-aligned above the right player card */}
              {sessionMode && (
                <Animated.View style={[styles.connectionMode, { opacity: codeVisible }]}>
                  <ConnectionModeButton
                    mode={sessionMode}
                    onPress={canChangeConnection ? cycleConnectionMode : undefined}
                  />
                </Animated.View>
              )}
            </View>

            <View style={styles.playerRow}>
              {sortedSlots.map((player, i) => (
                <LobbySlotBug
                  key={player?.peerId ?? `slot-${i}`}
                  player={player}
                  slotIndex={i}
                  localIsHost={props.isHost}
                  settingsOpen={showAdvanced}
                  onSettings={() => {
                    if (showAdvanced) settingsPanelRef.current?.close();
                    else setShowAdvanced(true);
                  }}
                  onKick={() => { if (player) props.onKickPlayer?.(player.peerId); }}
                />
              ))}
            </View>
          </View>

          {props.isHost && showAdvanced && (
            <LobbySettingsPanel
              ref={settingsPanelRef}
              gameId={props.gameId}
              onGameIdChange={props.onGameIdChange}
              buzzerDelay={props.buzzerDelay}
              onBuzzerDelayChange={props.onBuzzerDelayChange}
              buzzPenaltyEnabled={props.buzzPenaltyEnabled}
              onBuzzPenaltyChange={props.onBuzzPenaltyChange}
              fallbackGameId={fallbackGameId}
              getCachedGameInfo={getCachedGameInfo}
              round1Categories={round1Categories}
              round2Categories={round2Categories}
              airDate={airDate}
              seasonNumber={seasonNumber}
              gameInfoStatus={gameInfoStatus}
              connectionMode={sessionMode}
              onConnectionModeCycle={canChangeConnection ? cycleConnectionMode : undefined}
              onClose={() => setShowAdvanced(false)}
            />
          )}
        </Animated.View>

        {/* Drag-left → right-side ">" chevron (matches JoinGameScreen) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.exitIcon,
            styles.exitIconRight,
            { opacity: dragLeftChevronOpacity, transform: [{ translateX: dragLeftChevronTranslateX }] },
          ]}
        >
          <View style={styles.chevron}>
            <View style={[styles.chevronStroke, styles.chevronTop]} />
            <View style={[styles.chevronStroke, styles.chevronBottom]} />
          </View>
        </Animated.View>

        {/* Drag-right → left-side "<" chevron (matches JoinGameScreen) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.exitIcon,
            styles.exitIconLeft,
            { opacity: dragRightChevronOpacity, transform: [{ translateX: dragRightChevronTranslateX }] },
          ]}
        >
          <View style={[styles.chevron, styles.chevronFlipped]}>
            <View style={[styles.chevronStroke, styles.chevronTop]} />
            <View style={[styles.chevronStroke, styles.chevronBottom]} />
          </View>
        </Animated.View>

        {/* Drag-up → bottom-center green START pill */}
        {canStart && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.startPill,
              { opacity: startPillOpacity, transform: [{ translateY: startPillTranslateY }] },
            ]}
          >
            <View style={[styles.chevron, styles.chevronUp]}>
              <View style={[styles.chevronStroke, styles.chevronTop, styles.chevronStrokeWhite]} />
              <View style={[styles.chevronStroke, styles.chevronBottom, styles.chevronStrokeWhite]} />
            </View>
            <Text style={styles.startPillText} allowFontScaling={false}>START</Text>
          </Animated.View>
        )}

        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.gameStartCover,
            { opacity: gameStartCoverOpacity },
          ]}
        />
      </Animated.View>
    </View>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  page: {
    flex: 1,
    backgroundColor: colors.background,
  },
  gameStartCover: {
    zIndex: 1000,
    backgroundColor: colors.bg,
  },
  contentLayer: {
    // sits above board + gradient
  },
  // ── Bottom interactive section ─────────────────────────────────────────
  bottomSection: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingBottom: 18,  // keep bugs off the very bottom edge
  },
  playerRow: {
    flexDirection: 'row',
    gap: 10,
    // no bottom margin — paddingBottom on bottomSection handles the gap
  },
  // ── Lobby code ─────────────────────────────────────────────────────────
  codeBlock: {
    alignItems: 'center',
    marginBottom: 12,
    paddingTop: 8,  // Anton ascenders clip without breathing room
  },
  connectionMode: {
    position: 'absolute',
    right: 0,
    bottom: 12,  // sits on the code block's bottom margin, just above the cards
  },
  codeLabel: {
    fontFamily: typeTokens.board,
    fontSize: 14,
    color: colors.categoryText,
    marginTop: 2,
  },
  codeValue: {
    fontFamily: typeTokens.board,
    fontSize: 38,
    color: colors.gold,
    lineHeight: 52,
    textShadowColor: 'rgba(229,178,13,0.15)',
    textShadowOffset: { width: 0, height: 3 },
    textShadowRadius: 10,
  },
  // ── Exit chevron icons (JoinGameScreen pattern) ─────────────────────────
  exitIcon: {
    position: 'absolute',
    top: '45%',
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.cellRecessed,
    alignItems: 'center',
    justifyContent: 'center',
  },
  exitIconLeft: { left: 8 },
  exitIconRight: { right: 8 },
  chevron: {
    width: 24,
    height: 24,
  },
  chevronFlipped: {
    transform: [{ scaleX: -1 }],
  },
  chevronUp: {
    transform: [{ rotate: '-90deg' }],
  },
  chevronStrokeWhite: {
    backgroundColor: '#FFFFFF',
  },
  chevronStroke: {
    position: 'absolute',
    left: 4,
    width: 14,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  chevronTop: {
    top: 5.25,
    transform: [{ rotate: '-45deg' }],
  },
  chevronBottom: {
    top: 15.25,
    transform: [{ rotate: '45deg' }],
  },
  // ── Start pill ──────────────────────────────────────────────────────────
  startPill: {
    position: 'absolute',
    bottom: 100,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#2E7D32',
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 28,
  },
  startPillText: {
    fontFamily: typeTokens.ui700,
    fontSize: 15,
    letterSpacing: 2,
    color: '#FFFFFF',
  },
});

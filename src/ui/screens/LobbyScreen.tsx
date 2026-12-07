import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { GameData } from '../../data/gameLoader';
import type { SessionMode } from '../../session/sessionProvider';
import { useAppPreferences } from '../preferences/AppPreferencesContext';
import { colors, grid, type as typeTokens } from '../theme/tokens';
import { Board } from '../components/Board';
import { demoBoard } from '../fixtures/board';
import { LobbySettingsPanel, type LobbySettingsPanelHandle } from '../components/lobby/LobbySettingsPanel';
import { LobbySlotBug, type LobbyPlayer } from '../components/lobby/LobbySlotBug';
import { useLobbyGameInfo } from '../components/lobby/useLobbyGameInfo';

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
const EMPTY_BURNED: number[] = [];

// ─── Main lobby screen ─────────────────────────────────────────────────────

export function LobbyScreen(props: LobbyScreenProps) {
  const { width, height } = useWindowDimensions();
  const prefs = useAppPreferences();
  const canStart = props.isHost && props.players.length >= MAX_PLAYERS;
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
  // The backdrop board needs one native layout pass to determine its exact
  // value font size. Keep that pass covered so its first visible frame is
  // already fully typeset rather than a blank/fallback intermediate.
  const backdropCoverOpacity = useRef(new Animated.Value(1)).current;
  const backdropBoardRevealStartedRef = useRef(false);
  const handleBackdropBoardReady = useCallback(() => {
    if (backdropBoardRevealStartedRef.current) return;
    backdropBoardRevealStartedRef.current = true;
    requestAnimationFrame(() => {
      Animated.timing(backdropCoverOpacity, {
        toValue: 0,
        duration: 350,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }).start();
    });
  }, [backdropCoverOpacity]);

  const contentOpacity = useRef(new Animated.Value(1)).current;
  const codeVisible = useRef(new Animated.Value(0)).current;
  const fadeStartedRef = useRef(false);
  const pageX = useRef(new Animated.Value(0)).current;
  const gestureAxisRef = useRef<'horizontal' | 'vertical' | null>(null);
  const dragXRef = useRef(0);
  const dragYRef = useRef(0);
  const leavingRef = useRef(false);
  const startRequestedRef = useRef(false);
  const startDragY = useRef(new Animated.Value(0)).current;

  // ── Code label text: swaps when canStart changes ────────────────────────
  const [codeLabelText, setCodeLabelText] = useState('');
  const codeLabelOpacity = useRef(new Animated.Value(1)).current;
  // True once the cohesive initial reveal has run; guards the canStart swap.
  const initialRevealDoneRef = useRef(false);
  // Stable refs so the reveal callback doesn't go stale.
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;
  const sessionModeRef = useRef(props.sessionMode);
  sessionModeRef.current = props.sessionMode;

  const categoriesVisible = useRef(new Animated.Value(0)).current;

  // ── Code label fade-swap on canStart (only after initial reveal) ─────────
  useEffect(() => {
    if (!initialRevealDoneRef.current) return;
    const newText = canStart
      ? 'SWIPE UP TO START GAME'
      : 'SHARE THIS ' + (props.sessionMode ?? 'ONLINE').toUpperCase() + ' ROOM';
    Animated.timing(codeLabelOpacity, {
      toValue: 0,
      duration: 170,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) return;
      setCodeLabelText(newText);
      Animated.timing(codeLabelOpacity, {
        toValue: 1,
        duration: 170,
        useNativeDriver: true,
      }).start();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canStart]);

  // ── Fade out when game starts ─────────────────────────────────────────────

  useEffect(() => {
    if (!props.fadeOut || fadeStartedRef.current) return;
    fadeStartedRef.current = true;
    // This fade is the game-loading handoff, not optional decoration: it
    // keeps board measurement and fitting concealed on every device even
    // when the user's decorative animations preference is disabled.
    Animated.timing(contentOpacity, {
      toValue: 0,
      duration: 250,
      useNativeDriver: true,
    }).start(() => props.onFadeOutDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.fadeOut]);

  // ── Cohesive initial reveal ───────────────────────────────────────────────
  // Room code, label, and board categories all fade in as one unit.
  // Strategy: roomCode effect arms a ref + sets label text (still invisible).
  //           realBoard effect fires the parallel animation once both are ready.
  //           A fallback timer in the roomCode effect ensures the code block
  //           always appears even if categories never load.

  const roomCodeArmedRef = useRef(false);
  const revealFiredRef = useRef(false);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (props.roomCode <= 0) return;
    // Arm: set label text while the block is still invisible.
    roomCodeArmedRef.current = true;
    setCodeLabelText(
      canStartRef.current
        ? 'SWIPE UP TO START GAME'
        : 'SHARE THIS ' + (sessionModeRef.current ?? 'ONLINE').toUpperCase() + ' ROOM',
    );
    // Fallback: if categories never arrive, reveal the code block alone after 800ms.
    revealTimerRef.current = setTimeout(() => {
      if (revealFiredRef.current) return;
      revealFiredRef.current = true;
      initialRevealDoneRef.current = true;
      requestAnimationFrame(() => {
        Animated.timing(codeVisible, {
          toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
        }).start();
      });
    }, 800);
    return () => {
      if (revealTimerRef.current) { clearTimeout(revealTimerRef.current); revealTimerRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.roomCode]);

  useEffect(() => {
    if (!realBoard) {
      if (revealFiredRef.current) {
        // Post-reveal category reload (host changed game # mid-lobby).
        categoriesVisible.setValue(0);
      }
      return;
    }
    if (roomCodeArmedRef.current && !revealFiredRef.current) {
      // Both are ready — fire cohesive reveal.
      revealFiredRef.current = true;
      initialRevealDoneRef.current = true;
      if (revealTimerRef.current) { clearTimeout(revealTimerRef.current); revealTimerRef.current = null; }
      requestAnimationFrame(() => {
        Animated.parallel([
          Animated.timing(codeVisible, {
            toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
          }),
          Animated.timing(categoriesVisible, {
            toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
          }),
        ]).start();
      });
    } else if (revealFiredRef.current) {
      // Post-reveal category reload.
      requestAnimationFrame(() => {
        Animated.timing(categoriesVisible, {
          toValue: 1, duration: 350, easing: Easing.out(Easing.ease), useNativeDriver: true,
        }).start();
      });
    }
  }, [realBoard, codeVisible, categoriesVisible]);

  // ── R1/R2 category toggle ─────────────────────────────────────────────────
  // Tapping a category header fades in the Round Two category name.

  const catAnimsRef = useRef<Animated.Value[]>([]);
  const toggledColsRef = useRef<Set<number>>(new Set());

  // Keep per-column anims array in sync with column count.
  const colCount = lobbyBoard.categories.length;
  if (catAnimsRef.current.length !== colCount) {
    catAnimsRef.current = Array.from({ length: colCount }, (_, i) =>
      catAnimsRef.current[i] ?? new Animated.Value(0),
    );
  }

  // Reset toggles whenever a new game is loaded.
  useEffect(() => {
    toggledColsRef.current = new Set();
    catAnimsRef.current.forEach(a => a.setValue(0));
  }, [round1Categories]);

  const handleCategoryPress = useCallback((col: number) => {
    if (!round2Categories || !round2Categories[col]) return;
    const nowOn = !toggledColsRef.current.has(col);
    if (nowOn) toggledColsRef.current.add(col);
    else toggledColsRef.current.delete(col);
    const anim = catAnimsRef.current[col];
    if (anim) {
      Animated.timing(anim, {
        toValue: nowOn ? 1 : 0,
        duration: 220,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }).start();
    }
  }, [round2Categories]);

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

  const leaveLobby = useCallback((_direction: -1 | 1) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    // Page stays put; parent fades to black then transitions to menu.
    props.onLeave();
  }, [props]);

  const requestStart = useCallback(() => {
    if (!canStart || startRequestedRef.current) return;
    startRequestedRef.current = true;
    props.onStart();
    setTimeout(() => {
      startRequestedRef.current = false;
    }, 1000);
  }, [canStart, props.onStart]);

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
          leaveLobby(dragXRef.current < 0 ? -1 : 1);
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

  // Gradient: split between original and previous tweak for balance.
  const gradientLocations: [number, number] = [0.10, 0.47];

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

        {/* 1. Game board as non-interactive backdrop */}
        <View style={styles.boardBackdrop} pointerEvents="none">
          {/* Blank board (no category names) always visible as base layer */}
          <Board
            board={{ categories: demoBoard.categories.map(c => ({ ...c, name: '' })) }}
            burnedClueIds={EMPTY_BURNED}
            locked={true}
            onReady={handleBackdropBoardReady}
          />
          {/* Real categories fade in on top once loaded */}
          {realBoard && (
            <Animated.View style={[StyleSheet.absoluteFill, { opacity: categoriesVisible }]}>
              <Board board={realBoard} burnedClueIds={EMPTY_BURNED} locked={true} />
            </Animated.View>
          )}
          <Animated.View
            pointerEvents="none"
            style={[styles.boardTypesetCover, { opacity: backdropCoverOpacity }]}
          />
        </View>

        {/* 1b. Clickable category-toggle overlay (positioned over the board's category header row) */}
        {round2Categories && (() => {
          // Reproduce Board's flex layout to find the category row bounds.
          const totalFlexH = 6.25; // 1.25 cat + 5 clue rows
          const totalGapH = 5 * grid.lineWidth;
          const catRowH = (height - totalGapH) * 1.25 / totalFlexH;
          const colGap = grid.lineWidth;
          const colW = (width - (colCount - 1) * colGap) / colCount;
          return (
            <View
              style={[styles.catOverlayRow, { height: catRowH }]}
              pointerEvents="box-none"
            >
              {lobbyBoard.categories.map((cat, col) => {
                const r2Cat = round2Categories[col];
                if (!r2Cat) return null;
                const r2Missing = Math.max(0, 5 - r2Cat.clueCount);
                const r2Suffix = r2Missing === 0 ? '' : r2Missing === 1 ? '*' : `*${r2Missing}`;
                const r2Name = (r2Cat.name + r2Suffix).toUpperCase();
                const anim = catAnimsRef.current[col];
                if (!anim) return null;
                return (
                  <Pressable
                    key={col}
                    style={[styles.catOverlayCol, { width: colW, left: col * (colW + colGap) }]}
                    onPress={() => handleCategoryPress(col)}
                    accessibilityRole="button"
                    accessibilityLabel={`Toggle Round Two category: ${r2Name}`}
                  >
                    {/* R2 name fades in over the R1 name when toggled */}
                    <Animated.View
                      style={[StyleSheet.absoluteFill, styles.catOverlayPanel, { opacity: anim }]}
                      pointerEvents="none"
                    >
                      <Text
                        style={styles.catOverlayText}
                        numberOfLines={3}
                        adjustsFontSizeToFit
                        minimumFontScale={0.2}
                        allowFontScaling={false}
                      >
                        {r2Name}
                      </Text>
                    </Animated.View>
                  </Pressable>
                );
              })}
            </View>
          );
        })()}

        {/* 2. Gradient: fades board into the background colour */}
        <LinearGradient
          pointerEvents="none"
      colors={[colors.backgroundTransparent, colors.background]}
          locations={gradientLocations}
          style={styles.boardGradient}
        />

        {/* 3. Interactive content layer */}
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.contentLayer]}
        >

          {/* Bottom section: lobby code above, player bugs at the very bottom */}
          <View style={styles.bottomSection}>
            <Animated.View style={[styles.codeBlock, { opacity: codeVisible }]}>
              <Text style={styles.codeValue} allowFontScaling={false}>
                {props.roomCode > 0 ? props.roomCode : ''}
              </Text>
              <Animated.Text style={[styles.codeLabel, { opacity: codeLabelOpacity }]} allowFontScaling={false} numberOfLines={1}>
                {codeLabelText}
              </Animated.Text>
            </Animated.View>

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
              isHost={props.isHost}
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

        {/* Swipe-up → green START pill at bottom-center */}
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
  // Board fills entire page as backdrop, with a little breathing room around edges
  boardBackdrop: {
    position: 'absolute',
    top: 6,
    left: 8,
    right: 8,
    bottom: 0,
  },
  boardTypesetCover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.background,
  },
  // Gradient covers the full screen from top, fading board out high up
  boardGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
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
  // ── Category R1/R2 toggle overlay ───────────────────────────────────────
  catOverlayRow: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  catOverlayCol: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  // Full-cell overlay panel: same blue as board cells, fades in over R1 name
  catOverlayPanel: {
    backgroundColor: colors.cell,
    borderRadius: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
    paddingVertical: 4,
  },
  catOverlayText: {
    fontFamily: typeTokens.board,
    fontSize: 44,
    color: colors.categoryText,
    textAlign: 'center',
    transform: [{ scaleX: 0.85 }],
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

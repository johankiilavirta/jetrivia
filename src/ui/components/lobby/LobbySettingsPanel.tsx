import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { loadGameIndex, type GameInfo } from '../../../data/gameLoader';
import { nextCompleteGameNumber } from '../../../data/gameSelection';
import { sanitizeText } from '../../../engine/sanitizeText';
import type { SessionMode } from '../../../session/sessionProvider';
import { CONNECTION_NAMES } from '../../connectionModes';
import { useAppPreferences } from '../../preferences/AppPreferencesContext';
import { KeyboardSheet, useKeyboardSheet } from '../KeyboardSheet';
import { NumberKeyboard } from '../NumberKeyboard';
import { SettingsOverlay, type SettingsOverlayHandle } from '../SettingsOverlay';
import { colors, type as typeTokens } from '../../theme/tokens';
import type { LobbyCategoryPreview } from './useLobbyGameInfo';

export interface LobbySettingsPanelHandle {
  close: () => void;
}

export interface LobbySettingsPanelProps {
  gameId?: string | undefined;
  onGameIdChange?: ((id: string) => void) | undefined;
  buzzerDelay?: string | undefined;
  onBuzzerDelayChange?: ((delay: string) => void) | undefined;
  buzzPenaltyEnabled?: boolean | undefined;
  onBuzzPenaltyChange?: ((enabled: boolean) => void) | undefined;
  fallbackGameId: number;
  getCachedGameInfo: (gameNumber: number) => GameInfo | null;
  round1Categories: LobbyCategoryPreview[] | null;
  round2Categories: LobbyCategoryPreview[] | null;
  airDate: string | null;
  seasonNumber: number | null;
  gameInfoStatus: 'idle' | 'loading' | 'not-found';
  /** The room's transport. */
  connectionMode?: SessionMode | undefined;
  /** Switches to the next transport; omitted once a guest has joined. */
  onConnectionModeCycle?: (() => void) | undefined;
  onClose: () => void;
}

export const LobbySettingsPanel = forwardRef<LobbySettingsPanelHandle, LobbySettingsPanelProps>(
  function LobbySettingsPanel(props, ref) {
    const { height } = useWindowDimensions();
    const prefs = useAppPreferences();
    const {
      gameId,
      onGameIdChange,
      buzzerDelay,
      onBuzzerDelayChange,
      buzzPenaltyEnabled,
      onBuzzPenaltyChange,
      fallbackGameId,
      getCachedGameInfo,
      round1Categories,
      round2Categories,
      airDate,
      seasonNumber,
      gameInfoStatus,
      connectionMode,
      onConnectionModeCycle,
      onClose,
    } = props;

    // Settings: phase-1 = gradient grows from bottom; phase-2 = content fades in.
    const settingsScrollOffsetRef = useRef(0);
    const [settingsContentH, setSettingsContentH] = useState(0);
    const [settingsScrollH, setSettingsScrollH] = useState(0);

    const setupScrollRef = useRef<ScrollView | null>(null);
    const advancedYRef = useRef(0);
    const gameIdLayoutRef = useRef({ y: 0, height: 0 });
    const gameIdSwipeStartRef = useRef(0);
    const gameIdSwipeActiveRef = useRef(false);
    const [gameIdGestureActive, setGameIdGestureActive] = useState(false);
    const [buzzerDelayGestureActive, setBuzzerDelayGestureActive] = useState(false);
    const buzzerDelayStartRef = useRef(-1);
    const buzzerDelayValueRef = useRef(buzzerDelay ?? '-1');
    buzzerDelayValueRef.current = buzzerDelay ?? '-1';
    const buzzerDelayChangeRef = useRef(onBuzzerDelayChange);
    buzzerDelayChangeRef.current = onBuzzerDelayChange;
    const buzzerDelaySwipeActiveRef = useRef(false);
    const [keyboardField, setKeyboardField] = useState<'gameId' | 'buzzerDelay'>('gameId');
    const keyboardFieldRef = useRef<'gameId' | 'buzzerDelay'>('gameId');
    const buzzerDelayLayoutRef = useRef({ y: 0, height: 0 });
    const gameIdTouchReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const gameIdValueRef = useRef(gameId);
    gameIdValueRef.current = gameId;
    const gameIdChangeRef = useRef(onGameIdChange);
    gameIdChangeRef.current = onGameIdChange;

    const beginGameIdTouch = useCallback(() => {
      if (gameIdTouchReleaseTimerRef.current) {
        clearTimeout(gameIdTouchReleaseTimerRef.current);
        gameIdTouchReleaseTimerRef.current = null;
      }
      setGameIdGestureActive(true);
    }, []);

    const endGameIdTouch = useCallback(() => {
      if (gameIdTouchReleaseTimerRef.current) clearTimeout(gameIdTouchReleaseTimerRef.current);
      // Keep the ScrollView locked through the responder handoff and Pressable
      // release so it cannot steal the tail of a vertical picker gesture.
      gameIdTouchReleaseTimerRef.current = setTimeout(() => {
        gameIdTouchReleaseTimerRef.current = null;
        setGameIdGestureActive(false);
      }, 120);
    }, []);

    useEffect(() => () => {
      if (gameIdTouchReleaseTimerRef.current) {
        clearTimeout(gameIdTouchReleaseTimerRef.current);
      }
    }, []);

    // ── Keyboard sheet for game # & buzzer delay entry ──────────────────────

    const sheet = useKeyboardSheet(
      () => {
        const layout = keyboardFieldRef.current === 'buzzerDelay'
          ? buzzerDelayLayoutRef.current
          : gameIdLayoutRef.current;
        if (!layout.height) return;
        const keyboardTop = height - sheet.panelHeight;
        const targetTop = (keyboardTop - layout.height) / 2;
        const y = Math.max(0, layout.y - targetTop);
        requestAnimationFrame(() => {
          setupScrollRef.current?.scrollTo({ y, animated: true });
        });
      },
      () => setKeyboardField('gameId'),
    );
    // Depend on these stable fields, not `sheet`, so the callbacks and
    // PanResponder below are not rebuilt on every render.
    const { close: closeSheet, visible: sheetVisible } = sheet;

    const insertGameIdDigit = useCallback((digit: string) => {
      if (keyboardFieldRef.current === 'buzzerDelay') {
        const current = !buzzerDelay || Number(buzzerDelay) < 0 ? '' : buzzerDelay;
        if (digit === '.' && current.includes('.')) return;
        onBuzzerDelayChange?.(`${current}${digit}`.replace(/[^0-9.]/g, '').replace(/^0+(?=\d)/, ''));
        return;
      }
      onGameIdChange?.(`${gameId ?? ''}${digit}`.replace(/\D/g, '').replace(/^0+/, '').slice(0, 6));
    }, [buzzerDelay, gameId, onBuzzerDelayChange, onGameIdChange]);

    const backspaceGameId = useCallback(() => {
      if (keyboardFieldRef.current === 'buzzerDelay') {
        const current = !buzzerDelay || Number(buzzerDelay) < 0 ? '' : buzzerDelay;
        onBuzzerDelayChange?.(current.slice(0, -1) || '-1');
        return;
      }
      onGameIdChange?.((gameId ?? '').slice(0, -1));
    }, [buzzerDelay, gameId, onBuzzerDelayChange, onGameIdChange]);

    useEffect(() => {
      if (typeof window === 'undefined' || !window.addEventListener) return;
      const handler = (e: KeyboardEvent) => {
        if (!sheetVisible) return;
        if (/^\d$/.test(e.key)) {
          e.preventDefault();
          insertGameIdDigit(e.key);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          backspaceGameId();
        } else if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault();
          closeSheet();
        }
      };
      window.addEventListener('keydown', handler);
      return () => window.removeEventListener('keydown', handler);
    }, [backspaceGameId, closeSheet, insertGameIdDigit, sheetVisible]);

    // ── Open, close, and swipe-to-dismiss live in SettingsOverlay ───────────
    const overlayRef = useRef<SettingsOverlayHandle | null>(null);
    useImperativeHandle(ref, () => ({ close: () => overlayRef.current?.close() }), []);
    // The content is a nested ScrollView: only a pull from its top edge may
    // dismiss, or the ScrollView takes the gesture back mid-drag and the top
    // chevron flickers. Field responders still win while a keyboard is open.
    const canSwipeDown = useCallback(() => settingsScrollOffsetRef.current <= 0, []);

    // ── Picker gestures (memoized so they survive re-renders) ────────────────

    const updateGameIdFromSwipe = useCallback((dy: number, vy: number) => {
      const start = gameIdSwipeStartRef.current;
      const direction: -1 | 1 = dy < 0 ? 1 : -1;
      // Distance gives deliberate steps; velocity adds momentum while the
      // finger is still down, so a faster swipe visibly advances faster.
      const distanceSteps = Math.floor(Math.abs(dy) / 28);
      // PanResponder velocities are expressed in roughly px/ms (the same
      // scale used by the sheet's 0.7 swipe threshold). A quick flick therefore
      // adds several valid-game steps while a slow drag stays distance-driven.
      const momentumSteps = Math.floor(Math.abs(vy) * 4);
      const steps = Math.max(1, distanceSteps + momentumSteps);
      const next = nextCompleteGameNumber(
        start,
        direction,
        steps,
        loadGameIndex().totalGames,
        getCachedGameInfo,
        0,
      );
      if (String(next) !== gameIdValueRef.current) gameIdChangeRef.current?.(String(next));
    }, [getCachedGameInfo]);

    const gameIdResponder = useMemo(() => PanResponder.create({
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dy) > 10 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.35,
      onMoveShouldSetPanResponderCapture: (_event, gesture) =>
        Math.abs(gesture.dy) > 10 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.35,
      onPanResponderGrant: () => {
        beginGameIdTouch();
        const current = Number(gameIdValueRef.current);
        gameIdSwipeStartRef.current = Number.isFinite(current) && current >= 0
          ? current
          : fallbackGameId;
        gameIdSwipeActiveRef.current = false;
      },
      onPanResponderMove: (_event, gesture) => {
        gameIdSwipeActiveRef.current = true;
        updateGameIdFromSwipe(gesture.dy, gesture.vy);
      },
      onPanResponderRelease: () => {
        // Let a Pressable release that follows this responder event know that
        // it was a swipe, not a tap. Clear shortly afterward for the next tap.
        gameIdSwipeActiveRef.current = true;
        endGameIdTouch();
        setTimeout(() => { gameIdSwipeActiveRef.current = false; }, 100);
      },
      onPanResponderTerminate: () => {
        gameIdSwipeActiveRef.current = true;
        endGameIdTouch();
        setTimeout(() => { gameIdSwipeActiveRef.current = false; }, 100);
      },
    }), [beginGameIdTouch, endGameIdTouch, fallbackGameId, updateGameIdFromSwipe]);

    const buzzerDelayResponder = useMemo(() => PanResponder.create({
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dy) > 10 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.35,
      onMoveShouldSetPanResponderCapture: (_event, gesture) =>
        Math.abs(gesture.dy) > 10 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.35,
      onPanResponderGrant: () => {
        setBuzzerDelayGestureActive(true);
        const current = Number(buzzerDelayValueRef.current);
        buzzerDelayStartRef.current = Number.isFinite(current) && current >= -1 ? current : -1;
      },
      onPanResponderMove: (_event, gesture) => {
        buzzerDelaySwipeActiveRef.current = true;
        const start = buzzerDelayStartRef.current;
        const direction = gesture.dy < 0 ? 1 : -1;
        const steps = Math.max(1, Math.floor(Math.abs(gesture.dy) / 28));
        const next = start < 0
          ? (direction > 0 ? 0 : -1)
          : start === 0 && direction < 0
            ? -1
            : Math.max(0, Math.round((start + direction * steps * 0.5) * 2) / 2);
        buzzerDelayChangeRef.current?.(String(next));
      },
      onPanResponderRelease: () => {
        buzzerDelaySwipeActiveRef.current = true;
        setBuzzerDelayGestureActive(false);
        setTimeout(() => { buzzerDelaySwipeActiveRef.current = false; }, 100);
      },
      onPanResponderTerminate: () => {
        buzzerDelaySwipeActiveRef.current = true;
        setBuzzerDelayGestureActive(false);
        setTimeout(() => { buzzerDelaySwipeActiveRef.current = false; }, 100);
      },
    }), []);

    return (
      <SettingsOverlay
        editing={sheetVisible}
        ref={overlayRef}
        onClosed={onClose}
        onCloseStart={closeSheet}
        canSwipeDown={canSwipeDown}
        claimSwipes
        // Outside the dismiss gestures, so downward keyboard swipes are the
        // keyboard's own and never close settings.
        outside={(
          <KeyboardSheet controls={sheet}>
            <NumberKeyboard
              dark
              decimal={keyboardField === 'buzzerDelay'}
              onInsert={insertGameIdDigit}
              onBackspace={backspaceGameId}
            />
          </KeyboardSheet>
        )}
      >
      <ScrollView
        ref={setupScrollRef}
        style={styles.settingsScroll}
        contentContainerStyle={[
          styles.settingsScrollContent,
          { paddingBottom: 32 + (sheet.visible ? sheet.panelHeight : 0) },
        ]}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        scrollEnabled={settingsContentH > settingsScrollH && !gameIdGestureActive && !buzzerDelayGestureActive}
        scrollEventThrottle={16}
        bounces={false}
        onLayout={e => setSettingsScrollH(e.nativeEvent.layout.height)}
        onContentSizeChange={(_w, h) => setSettingsContentH(h)}
        onScroll={e => {
          settingsScrollOffsetRef.current = e.nativeEvent.contentOffset.y;
        }}
      >
        <View
          style={styles.advancedSection}
          onLayout={event => {
            advancedYRef.current = event.nativeEvent.layout.y;
          }}
        >
          <Text style={styles.gameSettingsTitle}>GAME SETTINGS</Text>

          <View style={styles.settingsTwoCol}>
            {/* ── Left column: quick toggles ── */}
            <View style={styles.settingsColLeft}>
              {connectionMode && (
                <View>
                  <Text style={styles.label} numberOfLines={1}>CONNECTION</Text>
                  <Pressable
                    style={styles.toggleBox}
                    onPress={onConnectionModeCycle}
                    disabled={!onConnectionModeCycle}
                    accessibilityRole="button"
                    accessibilityLabel={`Connection: ${CONNECTION_NAMES[connectionMode]}`}
                    accessibilityHint={onConnectionModeCycle
                      ? 'Switches the room to the next connection type'
                      : 'Locked while another player is in the room'}
                    accessibilityState={{ disabled: !onConnectionModeCycle }}
                  >
                    <Text
                      style={[styles.toggleText, !onConnectionModeCycle && styles.toggleLocked]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.6}
                    >
                      {CONNECTION_NAMES[connectionMode]}
                    </Text>
                  </Pressable>
                </View>
              )}

              <View>
                <Text style={styles.label} numberOfLines={1}>ANIMATIONS</Text>
                <Pressable
                  style={styles.toggleBox}
                  onPress={() => prefs.setAnimationsEnabled(!prefs.animationsEnabled)}
                >
                  <Text
                    style={[
                      styles.toggleText,
                      !prefs.animationsEnabled && styles.toggleTextOff,
                    ]}
                  >
                    {prefs.animationsEnabled ? 'ON' : 'OFF'}
                  </Text>
                </Pressable>
              </View>

              <View>
                <Text style={styles.label} numberOfLines={1}>VIBRATION</Text>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: prefs.vibrationEnabled }}
                  style={styles.toggleBox}
                  onPress={() => prefs.setVibrationEnabled(!prefs.vibrationEnabled)}
                >
                  <Text style={[styles.toggleText, !prefs.vibrationEnabled && styles.toggleTextOff]}>
                    {prefs.vibrationEnabled ? 'ON' : 'OFF'}
                  </Text>
                </Pressable>
              </View>

              <View>
                <Text style={styles.label} numberOfLines={1}>BUZZ PENALTY</Text>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: !!buzzPenaltyEnabled }}
                  style={styles.toggleBox}
                  onPress={() => onBuzzPenaltyChange?.(!buzzPenaltyEnabled)}
                >
                  <Text style={[styles.toggleText, !buzzPenaltyEnabled && styles.toggleTextOff]}>
                    {buzzPenaltyEnabled ? 'ON' : 'OFF'}
                  </Text>
                </Pressable>
              </View>

              <View>
                <Text style={styles.label} numberOfLines={1}>TEXT TO SPEECH</Text>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: prefs.textToSpeechEnabled }}
                  style={styles.toggleBox}
                  onPress={() => prefs.setTextToSpeechEnabled(!prefs.textToSpeechEnabled)}
                >
                  <Text style={[styles.toggleText, !prefs.textToSpeechEnabled && styles.toggleTextOff]}>
                    {prefs.textToSpeechEnabled ? 'ON' : 'OFF'}
                  </Text>
                </Pressable>
              </View>

              <View>
                <Text style={styles.label} numberOfLines={1}>CATEGORIES</Text>
                <View style={styles.catCountRow}>
                  {([1, 4, 5, 6] as const).map(n => {
                    const active = prefs.visibleCategories === n;
                    return (
                      <Pressable
                        key={n}
                        style={styles.catCountBtn}
                        onPress={() => prefs.setVisibleCategories(n)}
                      >
                        <Text style={[styles.catCountText, active && styles.catCountTextActive]}>
                          {n}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <View>
                <Text style={styles.label} numberOfLines={1}>BUZZER DELAY</Text>
                <View
                  style={styles.buzzerDelayTouchArea}
                  {...buzzerDelayResponder.panHandlers}
                  onTouchStart={() => setBuzzerDelayGestureActive(true)}
                  onTouchEnd={() => setBuzzerDelayGestureActive(false)}
                  onTouchCancel={() => setBuzzerDelayGestureActive(false)}
                >
                  <Pressable
                    style={styles.buzzerDelayInput}
                    accessibilityRole="button"
                    accessibilityLabel={`Buzzer delay ${Number(buzzerDelay) < 0 || !buzzerDelay ? 'default' : buzzerDelay}`}
                    onLayout={event => {
                      buzzerDelayLayoutRef.current = {
                        y: advancedYRef.current + event.nativeEvent.layout.y,
                        height: event.nativeEvent.layout.height,
                      };
                    }}
                    onPress={() => {
                      if (buzzerDelaySwipeActiveRef.current) {
                        buzzerDelaySwipeActiveRef.current = false;
                        return;
                      }
                      keyboardFieldRef.current = 'buzzerDelay';
                      setKeyboardField('buzzerDelay');
                      sheet.open();
                    }}
                  >
                    <Text style={styles.buzzerDelayText}>
                      {!buzzerDelay || Number(buzzerDelay) < 0 ? 'DEFAULT' : buzzerDelay}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </View>

            {/* ── Right column: game selection ── */}
            <View style={styles.settingsColRight}>
              <Text style={styles.label}>GAME #</Text>
              <View
                style={styles.gameIdPickerTouchArea}
                {...gameIdResponder.panHandlers}
                onTouchStart={beginGameIdTouch}
                onTouchEnd={endGameIdTouch}
                onTouchCancel={endGameIdTouch}
              >
                <Pressable
                  style={styles.input}
                  accessibilityRole="button"
                  accessibilityLabel={`Game number ${gameId || 'random'}`}
                  onLayout={event => {
                    gameIdLayoutRef.current = {
                      y: advancedYRef.current + event.nativeEvent.layout.y,
                      height: event.nativeEvent.layout.height,
                    };
                  }}
                  onPressIn={beginGameIdTouch}
                  onPressOut={endGameIdTouch}
                  onPress={() => {
                    if (gameIdSwipeActiveRef.current) {
                      gameIdSwipeActiveRef.current = false;
                      return;
                    }
                    keyboardFieldRef.current = 'gameId';
                    setKeyboardField('gameId');
                    sheet.open();
                  }}
                >
                  <Text style={[styles.inputText, !gameId && styles.inputPlaceholder]}>
                    {gameId || 'Random'}
                  </Text>
                </Pressable>
              </View>

              {gameInfoStatus === 'loading' && (
                <Text style={styles.gameInfoNote}>Loading…</Text>
              )}
              {gameInfoStatus === 'not-found' && (
                <Text style={styles.gameInfoNote}>Game not found</Text>
              )}

              {round1Categories && (
                <>
                  {(seasonNumber != null || airDate) && (
                    <Text style={styles.gameMetadata}>
                      {[
                        seasonNumber != null ? `Season ${seasonNumber}` : null,
                        airDate
                          ? (() => {
                              const date = new Date(airDate + 'T12:00:00');
                              return Number.isNaN(date.getTime())
                                ? airDate
                                : date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
                            })()
                          : null,
                      ].filter(Boolean).join('  ·  ')}
                    </Text>
                  )}

                  <View style={styles.categoryTwoCol}>
                    <View style={styles.categorySubCol}>
                      <Text style={styles.label}>
                        {'ROUND ONE' + (round1Categories.some(c => c.clueCount < 5) ? ' *' : '')}
                      </Text>
                      {round1Categories.map(({ name, clueCount }, i) => (
                        <View key={i} style={styles.categoryRow}>
                          <Text style={styles.categoryName}>{sanitizeText(name)}</Text>
                          {clueCount < 5 && <Text style={styles.clueCount}>{clueCount}/5</Text>}
                        </View>
                      ))}
                    </View>

                    {round2Categories && (
                      <View style={styles.categorySubCol}>
                        <Text style={styles.label}>
                          {'ROUND TWO' + (round2Categories.some(c => c.clueCount < 5) ? ' *' : '')}
                        </Text>
                        {round2Categories.map(({ name, clueCount }, i) => (
                          <View key={i} style={styles.categoryRow}>
                            <Text style={styles.categoryName}>{sanitizeText(name)}</Text>
                            {clueCount < 5 && <Text style={styles.clueCount}>{clueCount}/5</Text>}
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                </>
              )}
            </View>
          </View>
        </View>
      </ScrollView>
      </SettingsOverlay>
    );
  },
);

const styles = StyleSheet.create({
  settingsScroll: {
    flex: 1,
  },
  settingsScrollContent: {
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  // ── Settings content (two-column, on dark backdrop) ────────────────────
  advancedSection: {
    width: '100%',
    paddingHorizontal: 20,
    paddingBottom: 24,
  },
  gameSettingsTitle: {
    fontFamily: typeTokens.board,
    fontSize: 28,
    color: colors.categoryText,
    textAlign: 'center',
    marginBottom: 24,
  },
  settingsTwoCol: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 0,
  },
  settingsColLeft: {
    width: 148,
    gap: 20,
  },
  settingsColRight: {
    flex: 1,
  },
  toggleBox: {
    paddingVertical: 2,
  },
  toggleText: {
    fontFamily: typeTokens.board,
    fontSize: 26,
    color: colors.gold,
  },
  toggleTextOff: {
    color: '#444',
  },
  toggleLocked: {
    opacity: 0.45,
  },
  catCountRow: {
    flexDirection: 'row',
    gap: 14,
    alignSelf: 'flex-start',
  },
  catCountBtn: {
    paddingVertical: 2,
  },
  catCountText: {
    fontFamily: typeTokens.board,
    fontSize: 26,
    color: '#444',
  },
  catCountTextActive: {
    color: colors.gold,
  },
  label: {
    fontFamily: typeTokens.ui700,
    fontSize: 11,
    letterSpacing: 1.6,
    color: '#555',
    marginBottom: 2,
  },
  input: {
    justifyContent: 'center',
    marginBottom: 2,
  },
  // Keep the picker easy to grab without changing the visible input or
  // taking additional space away from the category list.
  gameIdPickerTouchArea: {
    marginTop: -8,
    marginHorizontal: -10,
    marginBottom: -56,
    paddingTop: 8,
    paddingHorizontal: 10,
    paddingBottom: 56,
  },
  buzzerDelayTouchArea: {
    minHeight: 34,
    justifyContent: 'center',
  },
  buzzerDelayInput: {
    minHeight: 30,
    justifyContent: 'center',
  },
  buzzerDelayText: {
    fontFamily: typeTokens.board,
    fontSize: 22,
    color: '#fff',
  },
  categoryTwoCol: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  categorySubCol: {
    flex: 1,
  },
  inputText: {
    fontFamily: typeTokens.board,
    fontSize: 30,
    color: '#fff',
  },
  inputPlaceholder: {
    color: '#333',
  },
  gameMetadata: {
    fontFamily: typeTokens.ui500,
    fontSize: 12,
    color: '#666',
    marginTop: 2,
  },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 1,
  },
  categoryName: {
    fontFamily: typeTokens.ui500,
    fontSize: 13,
    color: '#bbb',
  },
  clueCount: {
    fontFamily: typeTokens.ui500,
    fontSize: 12,
    color: '#e87c1e',
  },
  gameInfoNote: {
    fontFamily: typeTokens.ui500,
    fontSize: 12,
    color: '#666',
    marginTop: 6,
    fontStyle: 'italic',
  },
});

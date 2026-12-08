import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AnswerKeyboard } from '../components/AnswerKeyboard';
import { KeyboardSheet, useKeyboardSheet } from '../components/KeyboardSheet';
import { NumberKeyboard } from '../components/NumberKeyboard';
import { SettingsOverlay } from '../components/SettingsOverlay';
import type { CellRect } from '../components/BoardCell';
import { colors, type as typeTokens } from '../theme/tokens';
import { useAppPreferences } from '../preferences/AppPreferencesContext';

const SCREEN_TOP_PADDING = 64;
const SCREEN_SIDE_PADDING = 32;
const BUILD_TAG = 'board recovery-2026-07-18';

type SettingsField = 'playerName' | 'relayHost' | 'relayPort';

const HOST_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
  ['.', '-', ':', '⌫'],
];

function HostKeyboard({ onInsert, onBackspace }: { onInsert: (char: string) => void; onBackspace: () => void }) {
  return (
    <View style={styles.hostKeyboard}>
      {HOST_ROWS.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.hostKeyboardRow}>
          {row.map(label => (
            <Pressable
              key={label}
              style={({ pressed }) => [styles.hostKey, pressed && styles.hostKeyPressed]}
              onPress={() => {
                if (label === '⌫') onBackspace();
                else onInsert(label.toLowerCase());
              }}
            >
              <Text style={styles.hostKeyText} allowFontScaling={false}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

interface MainMenuScreenProps {
  onNewGame: () => void;
  onJoinGame: (sourceRect?: CellRect) => void;
  onHistory?: (() => void) | undefined;
}

export function MainMenuScreen(props: MainMenuScreenProps) {
  const prefs = useAppPreferences();
  const rootRef = useRef<View>(null);
  const joinButtonRef = useRef<View>(null);

  // ── Settings panel state ──────────────────────────────────────────────────
  const [showSettings, setShowSettings] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [activeField, setActiveField] = useState<SettingsField | null>(null);
  const [playerKeyboardMode, setPlayerKeyboardMode] = useState<'letters' | 'numbers'>('letters');
  const advancedYRef = useRef(0);
  const fieldLayoutRef = useRef<Record<SettingsField, { y: number; height: number }>>({
    playerName: { y: 0, height: 0 },
    relayHost: { y: 0, height: 0 },
    relayPort: { y: 0, height: 0 },
  });

  // ── Keyboard sheet ────────────────────────────────────────────────────────
  const sheet = useKeyboardSheet(
    undefined,
    () => setActiveField(null),
  );

  const scrollFieldIntoKeyboardWindow = useCallback((_field: SettingsField) => {
    // No-op: settings panel is non-scrolling; keyboard sheet slides up over content.
  }, []);

  const openKeyboard = useCallback((field: SettingsField) => {
    setActiveField(field);
    if (field === 'playerName') setPlayerKeyboardMode('letters');
    sheet.open();
    scrollFieldIntoKeyboardWindow(field);
  }, [sheet, scrollFieldIntoKeyboardWindow]);

  const insertChar = useCallback((char: string) => {
    if (activeField === 'playerName') {
      prefs.setPlayerName(`${prefs.playerName}${char}`.slice(0, 15));
    } else if (activeField === 'relayHost') {
      prefs.setRelayHost(`${prefs.relayHost}${char}`.slice(0, 64));
    } else if (activeField === 'relayPort') {
      prefs.setRelayPort(`${prefs.relayPort}${char}`.replace(/\D/g, '').slice(0, 5));
    }
  }, [activeField, prefs]);

  const backspaceChar = useCallback(() => {
    if (activeField === 'playerName') {
      prefs.setPlayerName(prefs.playerName.slice(0, -1));
    } else if (activeField === 'relayHost') {
      prefs.setRelayHost(prefs.relayHost.slice(0, -1));
    } else if (activeField === 'relayPort') {
      prefs.setRelayPort(prefs.relayPort.slice(0, -1));
    }
  }, [activeField, prefs]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const handler = (e: KeyboardEvent) => {
      if (!activeField) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        backspaceChar();
      } else if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        sheet.close();
      } else if (activeField === 'relayPort' && /^\d$/.test(e.key)) {
        e.preventDefault();
        insertChar(e.key);
      } else if (activeField === 'relayHost' && /^[a-zA-Z0-9.:-]$/.test(e.key)) {
        e.preventDefault();
        insertChar(e.key.toLowerCase());
      } else if (activeField === 'playerName' && (/^[a-zA-Z0-9]$/.test(e.key) || e.key === ' ')) {
        e.preventDefault();
        insertChar(e.key === ' ' ? ' ' : e.key.toUpperCase());
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [activeField, backspaceChar, sheet, insertChar]);

  // ── Open / close settings ─────────────────────────────────────────────────
  const { close: closeSheet } = sheet;
  const openSettings = useCallback(() => {
    closeSheet();
    setShowSettings(true);
  }, [closeSheet]);
  const handleSettingsClosed = useCallback(() => setShowSettings(false), []);

  // ── Join game with source rect ────────────────────────────────────────────
  const openJoinGame = () => {
    const root = rootRef.current;
    const button = joinButtonRef.current;
    if (!root || !button) {
      props.onJoinGame();
      return;
    }
    root.measureInWindow((rootX, rootY) => {
      button.measureInWindow((x, y, width, height) => {
        if (width <= 0 || height <= 0) {
          props.onJoinGame();
          return;
        }
        props.onJoinGame({
          x: x - rootX,
          y: y - rootY,
          width,
          height,
        });
      });
    });
  };

  return (
    <View ref={rootRef} collapsable={false} style={styles.root}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      >
        <View style={styles.buttons}>
          <Pressable
            style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
            onPress={props.onNewGame}
          >
            <Text style={styles.buttonText}>NEW GAME</Text>
          </Pressable>
          <Pressable
            ref={joinButtonRef}
            collapsable={false}
            style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
            onPress={openJoinGame}
          >
            <Text style={styles.buttonText}>JOIN GAME</Text>
          </Pressable>
          {props.onHistory && (
            <Pressable
              style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
              onPress={props.onHistory}
            >
              <Text style={styles.buttonText}>MATCH HISTORY</Text>
            </Pressable>
          )}
          <Pressable
            style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
            onPress={openSettings}
          >
            <Text style={styles.buttonText}>SETTINGS</Text>
          </Pressable>
        </View>
      </ScrollView>

      {/* Settings panel — gradient grows from bottom, content fades in */}
      {showSettings && (
        <SettingsOverlay
          editing={activeField !== null}
          onClosed={handleSettingsClosed}
          onCloseStart={closeSheet}
        >
        <View style={styles.settingsContent}>
          <Text style={styles.settingsTitle}>SETTINGS</Text>

          <View style={styles.settingsTwoCol}>
            {/* ── Left column: player identity + connection mode ── */}
            <View style={styles.settingsColLeft}>
              <View style={styles.settingGroup}>
                <Text style={styles.label} numberOfLines={1}>PLAYER NAME</Text>
                <Pressable
                  style={styles.input}
                  accessibilityRole="button"
                  accessibilityLabel={`Player name ${prefs.playerName || 'empty'}`}
                  onLayout={event => {
                    fieldLayoutRef.current.playerName = {
                      y: event.nativeEvent.layout.y,
                      height: event.nativeEvent.layout.height,
                    };
                  }}
                  onPress={() => openKeyboard('playerName')}
                >
                  <Text
                    style={[styles.inputText, !prefs.playerName && styles.inputPlaceholder]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.6}
                  >
                    {prefs.playerName || 'YOUR NAME'}
                  </Text>
                </Pressable>
              </View>

              <View style={styles.settingGroup}>
                <Text style={styles.label} numberOfLines={1}>QUESTION BANK</Text>
                <Pressable
                  style={styles.input}
                  accessibilityRole="button"
                  accessibilityLabel="Load one or more question JSON files"
                  onPress={prefs.importQuestions}
                >
                  <Text
                    style={styles.inputText}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.55}
                  >
                    {prefs.questionLibrary ? 'UPLOAD & REPLACE' : 'LOAD JSON FILES'}
                  </Text>
                </Pressable>
                <Text style={styles.questionStatus} numberOfLines={2}>
                  {prefs.questionImportStatus ??
                    (prefs.questionLibrary
                      ? `${prefs.questionLibrary.gameCount.toLocaleString()} IMPORTED GAMES · ${prefs.questionLibrary.sourceName}`
                      : 'BUILT-IN GAME 0 READY · NO FILE LOADED')}
                </Text>
              </View>

            </View>

            {/* ── Right column: toggles + advanced ── */}
            <View style={styles.settingsColRight}>
              <View style={styles.settingGroup}>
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

              <View style={styles.settingGroup}>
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

              {prefs.onlinePlayEnabled && (
                <>
                  <Pressable
                    style={styles.advancedToggle}
                    onPress={() => {
                      sheet.close();
                      setShowAdvanced(!showAdvanced);
                    }}
                  >
                    <Text style={styles.advancedToggleText}>
                      {showAdvanced ? '▾ ADVANCED' : '▸ ADVANCED'}
                    </Text>
                  </Pressable>

                  {showAdvanced && (
                    <View
                      style={styles.advancedSection}
                      onLayout={event => {
                        advancedYRef.current = event.nativeEvent.layout.y;
                      }}
                    >
                      <View style={styles.settingGroup}>
                        <Text style={styles.label}>RELAY HOST</Text>
                        <Pressable
                          style={styles.input}
                          accessibilityRole="button"
                          onLayout={event => {
                            fieldLayoutRef.current.relayHost = {
                              y: advancedYRef.current + event.nativeEvent.layout.y,
                              height: event.nativeEvent.layout.height,
                            };
                          }}
                          onPress={() => openKeyboard('relayHost')}
                        >
                          <Text
                            style={[styles.inputText, !prefs.relayHost && styles.inputPlaceholder]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                            minimumFontScale={0.5}
                          >
                            {prefs.relayHost || 'LOCALHOST'}
                          </Text>
                        </Pressable>
                      </View>

                      <View style={styles.settingGroup}>
                        <Text style={styles.label}>RELAY PORT</Text>
                        <Pressable
                          style={styles.input}
                          accessibilityRole="button"
                          onLayout={event => {
                            fieldLayoutRef.current.relayPort = {
                              y: advancedYRef.current + event.nativeEvent.layout.y,
                              height: event.nativeEvent.layout.height,
                            };
                          }}
                          onPress={() => openKeyboard('relayPort')}
                        >
                          <Text style={[styles.inputText, !prefs.relayPort && styles.inputPlaceholder]}>
                            {prefs.relayPort || '8787'}
                          </Text>
                        </Pressable>
                      </View>
                      <Text style={styles.buildTag}>{BUILD_TAG}</Text>
                    </View>
                  )}
                </>
              )}
            </View>
          </View>

        </View>

        <KeyboardSheet controls={sheet}>
          {activeField === 'relayPort' ? (
            <NumberKeyboard dark onInsert={insertChar} onBackspace={backspaceChar} />
          ) : activeField === 'relayHost' ? (
            <HostKeyboard onInsert={insertChar} onBackspace={backspaceChar} />
          ) : playerKeyboardMode === 'numbers' ? (
            <NumberKeyboard
              dark
              onInsert={insertChar}
              onBackspace={backspaceChar}
              onLetters={() => setPlayerKeyboardMode('letters')}
            />
          ) : (
            <AnswerKeyboard
              onInsert={insertChar}
              onBackspace={backspaceChar}
              onNumbers={() => setPlayerKeyboardMode('numbers')}
              final
            />
          )}
        </KeyboardSheet>
        </SettingsOverlay>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scroll: {
    flex: 1,
    width: '100%',
  },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: SCREEN_SIDE_PADDING,
    paddingTop: SCREEN_TOP_PADDING,
    paddingBottom: SCREEN_SIDE_PADDING,
  },
  buttons: {
    width: '100%',
    maxWidth: 280,
    gap: 12,
  },
  button: {
    backgroundColor: colors.cell,
    paddingVertical: 14,
    borderRadius: 6,
    alignItems: 'center',
  },
  buttonPressed: {
    backgroundColor: colors.activeOutline,
  },
  buttonText: {
    fontFamily: typeTokens.ui700,
    fontSize: 18,
    color: colors.gold,
  },
  // ── Settings gradient backdrop ───────────────────────────────────────────
  // ── Settings content ─────────────────────────────────────────────────────
  settingsContent: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 40,
    paddingBottom: 32,
  },
  settingsTwoCol: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 36,
  },
  settingsColLeft: {
    flex: 1,
    gap: 24,
  },
  settingsColRight: {
    flex: 1,
    gap: 24,
  },
  settingGroup: {},
  settingsTitle: {
    fontFamily: typeTokens.board,
    fontSize: 28,
    color: colors.categoryText,
    textAlign: 'center',
    marginBottom: 24,
  },
  label: {
    fontFamily: typeTokens.ui700,
    fontSize: 10,
    color: '#555',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  input: {
    minHeight: 34,
    justifyContent: 'center',
  },
  inputText: {
    fontFamily: typeTokens.board,
    fontSize: 30,
    color: '#fff',
  },
  inputPlaceholder: { color: '#333' },
  questionStatus: {
    marginTop: 2,
    fontFamily: typeTokens.ui500,
    fontSize: 10,
    lineHeight: 13,
    color: '#555',
    letterSpacing: 0.5,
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
  advancedToggle: {
    minHeight: 28,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
  advancedToggleText: {
    fontFamily: typeTokens.ui700,
    fontSize: 10,
    letterSpacing: 1.5,
    color: '#555',
  },
  advancedSection: {
    marginTop: 8,
    gap: 16,
  },
  buildTag: {
    marginTop: 8,
    fontFamily: typeTokens.ui500,
    fontSize: 11,
    color: 'rgba(255,255,255,0.16)',
  },
  hostKeyboard: { flex: 1, gap: 5 },
  hostKeyboardRow: { flex: 1, minHeight: 28, flexDirection: 'row', gap: 5 },
  hostKey: {
    flex: 1,
    backgroundColor: colors.cellFinal,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostKeyPressed: { backgroundColor: colors.activeOutline },
  hostKeyText: {
    fontFamily: typeTokens.ui500,
    fontSize: 16,
    color: '#FFFFFF',
  },
});

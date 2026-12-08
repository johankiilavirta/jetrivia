import { useEffect, useRef } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { SessionMode } from '../../session/sessionProvider';
import { SettingsOverlay, type SettingsOverlayHandle } from '../components/SettingsOverlay';
import { useAppPreferences } from '../preferences/AppPreferencesContext';
import { colors, type as typeTokens } from '../theme/tokens';

/** Title-case transport names for the room summary. */
const CONNECTION_LABELS: Record<SessionMode, string> = {
  bluetooth: 'Bluetooth',
  nearby: 'Wi-Fi',
  online: 'Online',
};

interface InGameSettingsScreenProps {
  onClose: () => void;
  onQuit: () => void;
  /** Host-only removal that leaves the current game running locally. */
  onKickPlayer?: (() => void) | undefined;
  showTextToSpeech?: boolean;
  showLastClueButton: boolean;
  onShowLastClueButtonChange: (visible: boolean) => void;
  roomCode?: number | undefined;
  sessionMode?: SessionMode | undefined;
}

export function InGameSettingsScreen(props: InGameSettingsScreenProps) {
  const prefs = useAppPreferences();
  const overlayRef = useRef<SettingsOverlayHandle | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') overlayRef.current?.close();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // ── Connection info ────────────────────────────────────────────────────────
  const connectionLabel = CONNECTION_LABELS[props.sessionMode ?? 'online'];

  return (
    <SettingsOverlay ref={overlayRef} onClosed={props.onClose}>
      <View style={styles.content}>
        <Text style={styles.title}>SETTINGS</Text>

        <View style={styles.threeCol}>
          {/* ── Left 40%: room summary, with quit anchored at the bottom ── */}
          <View style={styles.mainColLeft}>
            <View style={styles.connectionSummary}>
              <View style={styles.connSubLeft}>
                <Text style={styles.connSubLabel}>ROOM</Text>
                <Text style={[styles.connValue, styles.roomCodeValue]}>
                  {props.roomCode ?? '???'}
                </Text>
              </View>
              <View style={styles.connSubRight}>
                <Text style={styles.connSubLabel}>CONNECTION</Text>
                <Text style={styles.connValue}>{connectionLabel}</Text>
              </View>
            </View>

            <View>
              {props.onKickPlayer && (
                <Pressable
                  style={styles.kickBtn}
                  onPress={props.onKickPlayer}
                  accessibilityRole="button"
                  accessibilityLabel="Kick other player"
                >
                  <Text style={styles.kickText}>KICK PLAYER</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.quitBtn}
                onPress={props.onQuit}
                accessibilityRole="button"
                accessibilityLabel="Quit current game"
              >
                <Text style={styles.quitText}>QUIT GAME</Text>
              </Pressable>
            </View>
          </View>

          {/* ── Right 60%: game display settings ── */}
          <View style={styles.mainColRight}>
            <View style={styles.settingGroup}>
              <Text style={styles.label}>ANIMATIONS</Text>
              <Pressable
                style={styles.toggleBox}
                onPress={() => prefs.setAnimationsEnabled(!prefs.animationsEnabled)}
              >
                <Text style={[styles.toggleText, !prefs.animationsEnabled && styles.toggleTextOff]}>
                  {prefs.animationsEnabled ? 'ON' : 'OFF'}
                </Text>
              </Pressable>
            </View>

            <View style={styles.settingGroup}>
              <Text style={styles.label}>CATEGORIES</Text>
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

            <View style={styles.settingGroup}>
              <Text style={styles.label}>LAST CLUE</Text>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: props.showLastClueButton }}
                style={styles.toggleBox}
                onPress={() => props.onShowLastClueButtonChange(!props.showLastClueButton)}
              >
                <Text style={[styles.toggleText, !props.showLastClueButton && styles.toggleTextOff]}>
                  {props.showLastClueButton ? 'SHOWN' : 'HIDDEN'}
                </Text>
              </Pressable>
            </View>
          </View>

          {/* ── Third column: buzz accessibility ─────────────────────── */}
          <View style={styles.mainColBuzz}>
            <View style={styles.settingGroup}>
              <Text style={styles.label}>VIBRATION</Text>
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
            {props.showTextToSpeech && (
              <View style={styles.settingGroup}>
                <Text style={styles.label}>TEXT TO SPEECH</Text>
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
            )}
          </View>
        </View>
      </View>
    </SettingsOverlay>
  );
}

const styles = StyleSheet.create({
  // ── Gradient backdrop ────────────────────────────────────────────────────
  // ── Content ──────────────────────────────────────────────────────────────
  content: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 40,
    paddingBottom: 32,
    justifyContent: 'flex-start',
  },
  title: {
    fontFamily: typeTokens.board,
    fontSize: 28,
    color: colors.categoryText,
    textAlign: 'center',
    marginBottom: 28,
  },
  threeCol: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 24,
  },
  mainColLeft: {
    flex: 2,
    justifyContent: 'space-between',
    paddingBottom: 4,
  },
  mainColRight: {
    flex: 3,
    justifyContent: 'space-between',
    paddingBottom: 4,
  },
  mainColBuzz: {
    flex: 1.5,
    paddingBottom: 4,
  },
  settingGroup: {
    minHeight: 58,
  },
  label: {
    fontFamily: typeTokens.ui700,
    fontSize: 10,
    color: '#555',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    marginBottom: 6,
  },
  toggleBox: {
    paddingVertical: 2,
    alignSelf: 'flex-start',
  },
  toggleText: {
    fontFamily: typeTokens.board,
    fontSize: 26,
    color: colors.gold,
  },
  toggleTextOff: {
    color: '#444',
  },
  catCountRow: {
    flexDirection: 'row',
    gap: 14,
    maxWidth: 240,
  },
  catCountBtn: {
    minWidth: 48,
    paddingVertical: 4,
    alignItems: 'center',
  },
  catCountText: {
    fontFamily: typeTokens.board,
    fontSize: 22,
    color: '#444',
  },
  catCountTextActive: {
    color: colors.gold,
  },
  // ── 30 / 70 connection summary ───────────────────────────────────────────
  connectionSummary: {
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 78,
    paddingVertical: 8,
  },
  connSubLeft: {
    flex: 3,
    justifyContent: 'center',
  },
  connSubRight: {
    flex: 7,
    justifyContent: 'center',
    paddingLeft: 16,
  },
  connSubLabel: {
    fontFamily: typeTokens.ui700,
    fontSize: 9,
    color: '#444',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  connValue: {
    fontFamily: typeTokens.board,
    fontSize: 24,
    color: colors.categoryText,
    textTransform: 'uppercase',
  },
  roomCodeValue: {
    color: colors.categoryText,
    fontSize: 28,
  },
  // ── QUIT GAME ────────────────────────────────────────────────────────────
  quitBtn: {
    paddingVertical: 8,
    alignItems: 'flex-start',
    alignSelf: 'stretch',
  },
  quitText: {
    fontFamily: typeTokens.board,
    fontSize: 24,
    color: '#C96B68',
  },
  kickBtn: {
    paddingVertical: 8,
    alignItems: 'flex-start',
    alignSelf: 'stretch',
  },
  kickText: {
    fontFamily: typeTokens.board,
    fontSize: 24,
    color: colors.gold,
  },
});

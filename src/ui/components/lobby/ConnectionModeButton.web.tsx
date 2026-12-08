import { Pressable, StyleSheet } from 'react-native';
import type { SessionMode } from '../../../session/sessionProvider';
import { CONNECTION_NAMES } from '../../connectionModes';

const ICON_COLOR = 'rgba(255,255,255,0.55)';
const LOCKED_OPACITY = 0.55;

interface ConnectionModeButtonProps {
  mode: SessionMode;
  onPress?: (() => void) | undefined;
}

function ModeGlyph({ mode }: { mode: SessionMode }) {
  if (mode === 'nearby') {
    return (
      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={ICON_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12.55a11 11 0 0 1 14.08 0" />
        <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
        <circle cx="12" cy="19.5" r="1" fill={ICON_COLOR} stroke="none" />
      </svg>
    );
  }
  if (mode === 'bluetooth') {
    return (
      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={ICON_COLOR} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11" />
      </svg>
    );
  }
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={ICON_COLOR} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3.5 9h17" />
      <path d="M3.5 15h17" />
    </svg>
  );
}

export function ConnectionModeButton({ mode, onPress }: ConnectionModeButtonProps) {
  const name = CONNECTION_NAMES[mode];
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      hitSlop={12}
      style={({ pressed }) => [styles.button, !onPress && styles.locked, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={onPress ? `Connection: ${name}. Tap to switch.` : `Connection: ${name}`}
      accessibilityState={{ disabled: !onPress }}
    >
      <ModeGlyph mode={mode} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 28,
    height: 28,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  locked: {
    opacity: LOCKED_OPACITY,
  },
  pressed: {
    opacity: 0.4,
  },
});

import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import type { SessionMode } from '../../../session/sessionProvider';
import { CONNECTION_NAMES } from '../../connectionModes';

const ICONS: Record<SessionMode, ComponentProps<typeof Ionicons>['name']> = {
  bluetooth: 'bluetooth',
  nearby: 'wifi',
  online: 'globe-outline',
};

// Muted on purpose: the room code is the focus, this is secondary.
const ICON_COLOR = 'rgba(255,255,255,0.55)';
const LOCKED_OPACITY = 0.55;

interface ConnectionModeButtonProps {
  mode: SessionMode;
  /** Omit to show the transport without letting it change (a guest has
   *  joined, or this device is the guest). */
  onPress?: (() => void) | undefined;
}

/** The room's transport icon. The host taps it to switch while alone. */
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
      <Ionicons name={ICONS[mode]} size={20} color={ICON_COLOR} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 28,
    height: 28,
    alignItems: 'flex-end',  // glyph flush with the player card's right edge
    justifyContent: 'center',
  },
  locked: {
    opacity: LOCKED_OPACITY,
  },
  pressed: {
    opacity: 0.4,
  },
});

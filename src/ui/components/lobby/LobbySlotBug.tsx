import { useEffect, useRef } from 'react';
import { Alert, Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, type as typeTokens } from '../../theme/tokens';

export interface LobbyPlayer {
  peerId: string;
  name: string;
  isHost: boolean;
}

export interface LobbySlotBugProps {
  player: LobbyPlayer | null;
  slotIndex: number;       // 0 = host slot, 1 = guest slot
  localIsHost: boolean;    // true if the local user is the host
  settingsOpen: boolean;
  onSettings: () => void;
  onKick: () => void;
}

export function LobbySlotBug({ player, slotIndex, localIsHost, onSettings, onKick }: LobbySlotBugProps) {
  const isHostSlot = slotIndex === 0;
  const filled = player != null;
  const canKick = !isHostSlot && localIsHost && filled;
  const nameOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!filled) {
      nameOpacity.setValue(0);
      return;
    }
    // On the host's screen, the arriving guest fades into the existing host
    // bug. The guest's own lobby uses the same instant name handoff as the
    // rest of the join screen.
    if (localIsHost && !isHostSlot) {
      nameOpacity.setValue(0);
      requestAnimationFrame(() => {
        Animated.timing(nameOpacity, {
          toValue: 1,
          duration: 300,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }).start();
      });
    } else {
      nameOpacity.setValue(1);
    }
  }, [filled, isHostSlot, localIsHost, nameOpacity, player?.peerId]);

  const content = (
    <>
      {(isHostSlot || filled) && (
        <Text style={[bugStyles.roleLabel, !isHostSlot && bugStyles.roleLabelHidden]} allowFontScaling={false}>
          {isHostSlot ? 'HOST' : ''}
        </Text>
      )}
      {filled && (
        <Animated.Text
          style={[bugStyles.name, { opacity: nameOpacity }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.5}
          allowFontScaling={false}
        >
          {player.name.toUpperCase()}
        </Animated.Text>
      )}

      {/* Settings gear — only on host slot, only visible to the host */}
      {isHostSlot && localIsHost && (
        <Pressable
          style={bugStyles.settingsBtn}
          onPress={onSettings}
          accessibilityRole="button"
          accessibilityLabel="Open game settings"
        >
          <SettingsGlyph />
        </Pressable>
      )}

    </>
  );

  if (!canKick) return <View style={bugStyles.bug}>{content}</View>;

  return (
    <Pressable
      style={({ pressed }) => [bugStyles.bug, pressed && bugStyles.bugPressed]}
      accessibilityRole="button"
      accessibilityLabel={`Remove ${player.name} from the lobby`}
      onPress={() => {
        Alert.alert(
          'Remove player?',
          `Remove ${player.name} from this lobby?`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Remove', style: 'destructive', onPress: onKick },
          ],
        );
      }}
    >
      {content}
    </Pressable>
  );
}

// ─── Settings glyph (3-line equaliser icon) ────────────────────────────────

function SettingsGlyph() {
  return (
    <View style={glyphStyles.wrap}>
      <View style={[glyphStyles.stroke, glyphStyles.strokeTop]} />
      <View style={[glyphStyles.knob, glyphStyles.knobTop]} />
      <View style={[glyphStyles.stroke, glyphStyles.strokeMid]} />
      <View style={[glyphStyles.knob, glyphStyles.knobMid]} />
      <View style={[glyphStyles.stroke, glyphStyles.strokeBot]} />
      <View style={[glyphStyles.knob, glyphStyles.knobBot]} />
    </View>
  );
}

const bugStyles = StyleSheet.create({
  bug: {
    flex: 1,
    backgroundColor: colors.cell,
    borderRadius: 4,
    paddingVertical: 10,
    paddingHorizontal: 12,
    paddingRight: 44,  // room for action button
    justifyContent: 'center',
    minHeight: 64,
  },
  roleLabel: {
    fontFamily: typeTokens.ui700,
    fontSize: 9,
    letterSpacing: 1.8,
    color: colors.gold,
    opacity: 0.75,
    marginBottom: 3,
    height: 11,
  },
  roleLabelHidden: {
    opacity: 0,
  },
  name: {
    fontFamily: typeTokens.board,
    fontSize: 22,
    color: colors.categoryText,
    letterSpacing: 0.3,
  },
  bugPressed: {
    opacity: 0.8,
  },
  settingsBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

const glyphStyles = StyleSheet.create({
  wrap: { width: 20, height: 18 },
  stroke: {
    position: 'absolute',
    left: 1,
    width: 18,
    height: 2,
    borderRadius: 1,
    backgroundColor: colors.categoryText,
  },
  knob: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 1.5,
    borderColor: colors.categoryText,
    backgroundColor: colors.cellRecessed,
  },
  strokeTop: { top: 1 },
  strokeMid: { top: 8 },
  strokeBot: { top: 15 },
  knobTop: { top: -1, left: 4 },
  knobMid: { top: 6, right: 3 },
  knobBot: { top: 13, left: 7 },
});

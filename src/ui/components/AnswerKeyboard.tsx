import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, type as typeTokens } from '../theme/tokens';

/** In-app keyboard, so the iOS system keyboard never appears. */

const LETTER_ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
];

const BACKSPACE = '⌫';

const KEY_RADIUS = 8;

interface AnswerKeyboardProps {
  onInsert: (char: string) => void;
  onBackspace: () => void;
  onNumbers?: () => void;
  final?: boolean;
}

function Key({
  label,
  flex = 1,
  final = false,
  onPress,
}: {
  label: string;
  flex?: number;
  final?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.key, final && styles.keyFinal, { flex }, pressed && styles.keyPressed]}
      onPress={onPress}
    >
      <Text style={styles.keyText} allowFontScaling={false}>
        {label}
      </Text>
    </Pressable>
  );
}

export const AnswerKeyboard = memo(function AnswerKeyboard({ onInsert, onBackspace, onNumbers, final = false }: AnswerKeyboardProps) {
  return (
    <View style={styles.keyboard}>
      {LETTER_ROWS.map((row, i) => (
        <View key={i} style={styles.row}>
          {row.map(ch => (
            <Key key={ch} label={ch} final={final} onPress={() => onInsert(ch)} />
          ))}
          {i === LETTER_ROWS.length - 1 && (
            <Key label={BACKSPACE} flex={2} final={final} onPress={onBackspace} />
          )}
        </View>
      ))}
      <View style={styles.row}>
        {onNumbers ? (
          <Key label="123" flex={2} final={final} onPress={onNumbers} />
        ) : (
          <View style={styles.spacer} />
        )}
        <Key label="SPACE" flex={4} final={final} onPress={() => onInsert(' ')} />
        <View style={styles.spacer} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  keyboard: {
    flex: 1,
    gap: 5,
  },
  row: {
    flex: 1,
    minHeight: 40,
    flexDirection: 'row',
    gap: 5,
  },
  spacer: {
    flex: 3,
  },
  key: {
    backgroundColor: colors.cell,
    borderRadius: KEY_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyFinal: {
    backgroundColor: colors.cellFinal,
  },
  keyPressed: {
    backgroundColor: colors.activeOutline,
  },
  keyText: {
    fontFamily: typeTokens.ui500,
    fontSize: 17,
    color: '#FFFFFF',
  },
});

import { memo, useCallback, useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { AutoFitText } from './AutoFitText';
import { colors, radius, type as typeTokens } from '../theme/tokens';

export const CAT_PAD_X = 3;
export const CAT_PAD_Y = 4;

interface CategoryCellProps {
  index?: number | undefined;
  name: string;
  flashDelay?: number | undefined;
  textOpacityOverride?: Animated.Value | undefined;
  precomputedFit?: { fontSize: number; text: string } | undefined;
  maxFontSize?: number | undefined;
  onFinalTextLayout?: ((index: number) => void) | undefined;
}

export const CategoryCell = memo(function CategoryCell({
  index,
  name,
  flashDelay,
  textOpacityOverride,
  precomputedFit,
  maxFontSize = 44,
  onFinalTextLayout,
}: CategoryCellProps) {
  const mountFlashDelay = useRef(flashDelay).current;
  const textOpacity = useRef(new Animated.Value(mountFlashDelay != null ? 0 : 1)).current;

  useEffect(() => {
    if (mountFlashDelay == null) return;
    const t = setTimeout(() => {
      Animated.timing(textOpacity, { toValue: 1, duration: 80, easing: Easing.out(Easing.ease), useNativeDriver: true }).start();
    }, mountFlashDelay);
    return () => clearTimeout(t);
  }, [mountFlashDelay, textOpacity]);

  const handleTextLayout = useCallback(() => {
    if (index != null) onFinalTextLayout?.(index);
  }, [index, onFinalTextLayout]);

  const layerOpacity = textOpacityOverride ?? (flashDelay != null ? textOpacity : undefined);

  return (
    <View style={styles.cell}>
      <Animated.View style={[styles.textLayer, layerOpacity != null && { opacity: layerOpacity }]}>
        {precomputedFit ? (
          <View style={styles.fitWrap}>
            <Text
              key={`${precomputedFit.fontSize.toFixed(3)}:${precomputedFit.text}`}
              style={[styles.text, { fontSize: precomputedFit.fontSize, lineHeight: precomputedFit.fontSize * 1.28 }]}
              numberOfLines={3}
              allowFontScaling={false}
              onTextLayout={onFinalTextLayout ? handleTextLayout : undefined}
            >
              {precomputedFit.text}
            </Text>
          </View>
        ) : (
          <AutoFitText style={styles.text} maxLines={3} min={8} max={maxFontSize} widthScale={0.85}>
            {name.toUpperCase()}
          </AutoFitText>
        )}
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  cell: {
    flex: 1,
    backgroundColor: colors.cell,
    borderRadius: radius,
    paddingHorizontal: 3,
    paddingVertical: 4,
  },
  textLayer: {
    flex: 1,
  },
  fitWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    fontFamily: typeTokens.board,
    color: colors.categoryText,
    textAlign: 'center',
    transform: [{ scaleX: 0.85 }],
  },
});

import { useEffect, useRef } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';

export function BlinkingCaret({ style }: { style: StyleProp<ViewStyle> }) {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    opacity.setValue(1);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0, duration: 40, delay: 520, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 40, delay: 520, useNativeDriver: true }),
      ]),
    );
    const frame = requestAnimationFrame(() => loop.start());
    return () => {
      cancelAnimationFrame(frame);
      loop.stop();
    };
  }, [opacity]);
  return <Animated.View style={[style, { opacity }]} />;
}

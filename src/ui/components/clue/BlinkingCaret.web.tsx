import { useEffect, useRef } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

const BLINK_KEYFRAMES: Keyframe[] = [
  { opacity: 1, offset: 0 },
  { opacity: 1, offset: 520 / 1120 },
  { opacity: 0, offset: 560 / 1120 },
  { opacity: 0, offset: 1080 / 1120 },
  { opacity: 1, offset: 1 },
];

export function BlinkingCaret({ style }: { style: StyleProp<ViewStyle> }) {
  const ref = useRef<View>(null);
  useEffect(() => {
    const node = ref.current as unknown as HTMLElement | null;
    if (!node || typeof node.animate !== 'function') return;
    const animation = node.animate(BLINK_KEYFRAMES, { duration: 1120, iterations: Infinity });
    return () => animation.cancel();
  }, []);
  return <View ref={ref} style={style} />;
}

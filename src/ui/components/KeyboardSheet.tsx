import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { colors } from '../theme/tokens';

const SHEET_MIN_HEIGHT = 208;
const SHEET_MAX_HEIGHT = 272;
const SHEET_HEIGHT_PCT = 0.272;
const SHEET_BOTTOM_OVERHANG = 56;
const SHEET_RADIUS = 18;
const DISMISS_THRESHOLD_PX = 80;
const DISMISS_VELOCITY_PX_PER_MS = 0.5;
const FLICK_PROJECTION_MS = 120;

export interface KeyboardSheetControls {
  visible: boolean;
  panelHeight: number;
  open: () => void;
  close: () => void;
}

export function useKeyboardSheet(
  onOpen?: () => void,
  onClose?: () => void,
): KeyboardSheetControls & { _render: RenderState } {
  const { height } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  const [mounted, setMounted] = useState(false);

  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const panelHeight = Math.min(
    SHEET_MAX_HEIGHT,
    Math.max(SHEET_MIN_HEIGHT, Math.round(height * SHEET_HEIGHT_PCT)),
  );

  const kb = useRef(new Animated.Value(0)).current;
  const kbDrag = useRef(new Animated.Value(0)).current;
  const visibleRef = useRef(false);

  const open = useCallback(() => {
    kbDrag.setValue(0);
    setMounted(true);
    setVisible(true);
    visibleRef.current = true;
    onOpenRef.current?.();
  }, [kbDrag]);

  const close = useCallback(() => {
    setVisible(false);
    visibleRef.current = false;
  }, []);

  useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        Animated.spring(kb, {
          toValue: 1,
          speed: 16,
          bounciness: 4,
          useNativeDriver: true,
        }).start();
      });
    } else {
      Animated.timing(kb, {
        toValue: 0,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          setMounted(false);
          onCloseRef.current?.();
        }
      });
    }
  }, [visible, kb]);

  const panelRise = useMemo(
    () => kb.interpolate({ inputRange: [0, 1], outputRange: [panelHeight, 0] }),
    [kb, panelHeight],
  );

  const responder = useMemo(() => {
    const snapBack = () =>
      Animated.spring(kbDrag, {
        toValue: 0,
        speed: 22,
        bounciness: 0,
        useNativeDriver: true,
      }).start();

    const finishDismiss = () => {
      Animated.timing(kbDrag, {
        toValue: panelHeight,
        duration: 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) return;
        kb.setValue(0);
        kbDrag.setValue(0);
        setVisible(false);
        visibleRef.current = false;
        setMounted(false);
        onCloseRef.current?.();
      });
    };

    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => {
        const vert = Math.abs(g.dy) > 15 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5;
        return vert && visibleRef.current && g.dy > 0;
      },
      onMoveShouldSetPanResponderCapture: (_e, g) => {
        const vert = Math.abs(g.dy) > 15 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5;
        return vert && visibleRef.current && g.dy > 0;
      },
      onPanResponderMove: (_e, g) => {
        if (visibleRef.current && g.dy > 0) {
          kbDrag.setValue(Math.min(g.dy, panelHeight));
        }
      },
      onPanResponderRelease: (_e, g) => {
        if (visibleRef.current && g.dy > 0) {
          const projected = g.dy + Math.max(0, g.vy) * FLICK_PROJECTION_MS;
          if (
            g.dy > DISMISS_THRESHOLD_PX ||
            (g.dy > 24 && projected > DISMISS_THRESHOLD_PX && g.vy > DISMISS_VELOCITY_PX_PER_MS)
          ) {
            finishDismiss();
          } else {
            snapBack();
          }
        }
      },
      onPanResponderTerminate: snapBack,
    });
  }, [kb, kbDrag, panelHeight]);

  // Memoized so screens can list `sheet` as a hook dependency without
  // rebuilding their callbacks and listeners on every render.
  return useMemo(
    () => ({
      visible,
      panelHeight,
      open,
      close,
      _render: { mounted, panelRise, kbDrag, responder, panelHeight, close },
    }),
    [visible, panelHeight, open, close, mounted, panelRise, kbDrag, responder],
  );
}

interface RenderState {
  mounted: boolean;
  panelRise: Animated.AnimatedInterpolation<number>;
  kbDrag: Animated.Value;
  responder: ReturnType<typeof PanResponder.create>;
  panelHeight: number;
  close: () => void;
}

interface KeyboardSheetProps {
  controls: KeyboardSheetControls & { _render: RenderState };
  children: React.ReactNode;
}

export function KeyboardSheet({ controls, children }: KeyboardSheetProps) {
  const { visible, _render: r } = controls;

  return (
    <>
      {visible && (
        <Pressable
          style={styles.dismissLayer}
          accessibilityRole="button"
          accessibilityLabel="Dismiss keyboard"
          onPress={r.close}
        />
      )}
      {r.mounted && (
        <Animated.View
          style={[
            styles.sheetWrap,
            { transform: [{ translateY: Animated.add(r.panelRise, r.kbDrag) }] },
          ]}
          {...r.responder.panHandlers}
        >
          <View style={[styles.sheet, { height: r.panelHeight + SHEET_BOTTOM_OVERHANG }]}>
            <Pressable onPress={() => {}} style={[styles.sheetInner, { height: r.panelHeight }]}>
              <View style={styles.keypad}>
                {children}
              </View>
            </Pressable>
          </View>
        </Animated.View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  dismissLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
  },
  sheetWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -SHEET_BOTTOM_OVERHANG,
    alignItems: 'center',
    zIndex: 2,
  },
  sheet: {
    width: '96%',
    backgroundColor: colors.cellFinalRecessed,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    overflow: 'hidden',
  },
  sheetInner: {
    paddingHorizontal: 12,
    paddingBottom: 14,
  },
  keypad: {
    flex: 1,
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
  },
});

import { useCallback, useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { BoardDefinition } from '../../../data/boardTypes';
import { demoBoard } from '../../fixtures/board';
import { Board } from '../Board';
import { colors, grid, type as typeTokens } from '../../theme/tokens';
import type { LobbyCategoryPreview } from './useLobbyGameInfo';

const EMPTY_BURNED: number[] = [];
// Gradient: split between original and previous tweak for balance.
const GRADIENT_LOCATIONS: [number, number] = [0.10, 0.47];
const BLANK_DEMO_BOARD: BoardDefinition = {
  categories: demoBoard.categories.map(c => ({ ...c, name: '' })),
};

export interface LobbyBoardBackdropProps {
  lobbyBoard: BoardDefinition;
  realBoard: BoardDefinition | null;
  categoriesVisible: Animated.Value;
  round1Categories: LobbyCategoryPreview[] | null;
  round2Categories: LobbyCategoryPreview[] | null;
}

/**
 * Renders the lobby's non-interactive board backdrop, its first-frame typeset
 * cover, the clickable Round 1 / Round 2 category preview toggle overlay, and
 * the bottom gradient fade.
 */
export function LobbyBoardBackdrop({
  lobbyBoard,
  realBoard,
  categoriesVisible,
  round1Categories,
  round2Categories,
}: LobbyBoardBackdropProps) {
  const { width, height } = useWindowDimensions();

  // The backdrop board needs one native layout pass to determine its exact
  // value font size. Keep that pass covered so its first visible frame is
  // already fully typeset rather than a blank/fallback intermediate.
  const backdropCoverOpacity = useRef(new Animated.Value(1)).current;
  const backdropBoardRevealStartedRef = useRef(false);
  const handleBackdropBoardReady = useCallback(() => {
    if (backdropBoardRevealStartedRef.current) return;
    backdropBoardRevealStartedRef.current = true;
    requestAnimationFrame(() => {
      Animated.timing(backdropCoverOpacity, {
        toValue: 0,
        duration: 350,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }).start();
    });
  }, [backdropCoverOpacity]);

  // ── R1/R2 category toggle ─────────────────────────────────────────────────
  // Tapping a category header fades in the Round Two category name.
  const catAnimsRef = useRef<Animated.Value[]>([]);
  const toggledColsRef = useRef<Set<number>>(new Set());

  // Keep per-column anims array in sync with column count.
  const colCount = lobbyBoard.categories.length;
  if (catAnimsRef.current.length !== colCount) {
    catAnimsRef.current = Array.from({ length: colCount }, (_, i) =>
      catAnimsRef.current[i] ?? new Animated.Value(0),
    );
  }

  // Reset toggles whenever a new game is loaded.
  useEffect(() => {
    toggledColsRef.current = new Set();
    catAnimsRef.current.forEach(a => a.setValue(0));
  }, [round1Categories]);

  const handleCategoryPress = useCallback((col: number) => {
    if (!round2Categories || !round2Categories[col]) return;
    const nowOn = !toggledColsRef.current.has(col);
    if (nowOn) toggledColsRef.current.add(col);
    else toggledColsRef.current.delete(col);
    const anim = catAnimsRef.current[col];
    if (anim) {
      Animated.timing(anim, {
        toValue: nowOn ? 1 : 0,
        duration: 220,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }).start();
    }
  }, [round2Categories]);

  // Reproduce Board's flex layout to find the category row bounds.
  const totalFlexH = 6.25; // 1.25 cat + 5 clue rows
  const totalGapH = 5 * grid.lineWidth;
  const catRowH = (height - totalGapH) * 1.25 / totalFlexH;
  const colGap = grid.lineWidth;
  const colW = (width - (colCount - 1) * colGap) / colCount;

  return (
    <>
      {/* 1. Game board as non-interactive backdrop */}
      <View style={styles.boardBackdrop} pointerEvents="none">
        {/* Blank board (no category names) always visible as base layer */}
        <Board
          board={BLANK_DEMO_BOARD}
          burnedClueIds={EMPTY_BURNED}
          locked={true}
          onReady={handleBackdropBoardReady}
        />
        {/* Real categories fade in on top once loaded */}
        {realBoard && (
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: categoriesVisible }]}>
            <Board board={realBoard} burnedClueIds={EMPTY_BURNED} locked={true} />
          </Animated.View>
        )}
        <Animated.View
          pointerEvents="none"
          style={[styles.boardTypesetCover, { opacity: backdropCoverOpacity }]}
        />
      </View>

      {/* 1b. Clickable category-toggle overlay (positioned over the board's category header row) */}
      {round2Categories && (
        <View
          style={[styles.catOverlayRow, { height: catRowH }]}
          pointerEvents="box-none"
        >
          {lobbyBoard.categories.map((_cat, col) => {
            const r2Cat = round2Categories[col];
            if (!r2Cat) return null;
            const r2Missing = Math.max(0, 5 - r2Cat.clueCount);
            const r2Suffix = r2Missing === 0 ? '' : r2Missing === 1 ? '*' : `*${r2Missing}`;
            const r2Name = (r2Cat.name + r2Suffix).toUpperCase();
            const anim = catAnimsRef.current[col];
            if (!anim) return null;
            return (
              <Pressable
                key={col}
                style={[styles.catOverlayCol, { width: colW, left: col * (colW + colGap) }]}
                onPress={() => handleCategoryPress(col)}
                accessibilityRole="button"
                accessibilityLabel={`Toggle Round Two category: ${r2Name}`}
              >
                {/* R2 name fades in over the R1 name when toggled */}
                <Animated.View
                  style={[StyleSheet.absoluteFill, styles.catOverlayPanel, { opacity: anim }]}
                  pointerEvents="none"
                >
                  <Text
                    style={styles.catOverlayText}
                    numberOfLines={3}
                    adjustsFontSizeToFit
                    minimumFontScale={0.2}
                    allowFontScaling={false}
                  >
                    {r2Name}
                  </Text>
                </Animated.View>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* 2. Gradient: fades board into the background colour */}
      <LinearGradient
        pointerEvents="none"
        colors={[colors.backgroundTransparent, colors.background]}
        locations={GRADIENT_LOCATIONS}
        style={styles.boardGradient}
      />
    </>
  );
}

const styles = StyleSheet.create({
  // Board fills entire page as backdrop, with a little breathing room around edges
  boardBackdrop: {
    position: 'absolute',
    top: 6,
    left: 8,
    right: 8,
    bottom: 0,
  },
  boardTypesetCover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.background,
  },
  // Gradient covers the full screen from top, fading board out high up
  boardGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  // ── Category R1/R2 toggle overlay ───────────────────────────────────────
  catOverlayRow: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  catOverlayCol: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  // Full-cell overlay panel: same blue as board cells, fades in over R1 name
  catOverlayPanel: {
    backgroundColor: colors.cell,
    borderRadius: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
    paddingVertical: 4,
  },
  catOverlayText: {
    fontFamily: typeTokens.board,
    fontSize: 44,
    color: colors.categoryText,
    textAlign: 'center',
    transform: [{ scaleX: 0.85 }],
  },
});

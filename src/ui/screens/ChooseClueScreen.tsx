import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import type { GameState } from '../../engine/types';
import { Board } from '../components/Board';
import type { CellRect } from '../components/BoardCell';
import { PLAYER_BAR_HEIGHT, PLAYER_BLOCK_HEIGHT, PlayerHeader } from '../components/PlayerHeader';
import type { BoardDefinition } from '../../data/boardTypes';
import { CARD_BOTTOM_MARGIN, CARD_H_PAD } from './ClueScreen';
import { colors } from '../theme/tokens';

interface ChooseClueScreenProps {
  state: GameState;
  localPlayerId: string;
  board: BoardDefinition;
  onSelectClue?: ((clueId: number, rect: CellRect) => void) | undefined;
  onCellRect?: ((clueId: number, rect: CellRect) => void) | undefined;
  onSkipClue?: ((clueId: number) => void) | undefined;
  disconnectedPlayerId?: string | null;
  promotingPlayerId?: string | null;
  recovering?: boolean;
  boardAnimKey?: number | undefined;
  onBoardVisible?: (() => void) | undefined;
  judgingPlayerId?: string | null | undefined;
  animationsEnabled?: boolean;
}

export function ChooseClueScreen({
  state,
  localPlayerId,
  board,
  onSelectClue,
  onCellRect,
  onSkipClue,
  disconnectedPlayerId,
  promotingPlayerId,
  recovering = false,
  boardAnimKey,
  onBoardVisible,
  judgingPlayerId,
  animationsEnabled = true,
}: ChooseClueScreenProps) {
  const locked =
    recovering || (state.currentTurnPlayerId !== null && state.currentTurnPlayerId !== localPlayerId);

  const isFinalWager = state.activeClue?.id === -1;

  // The FJ backdrop above always leaves the bar's strip open; the bar itself
  // slides away only while everyone types their answer (scores would spoil
  // the wagers) and slides back up for the wager and the judging reveal.
  const barHidden = state.status === 'FINAL_ANSWER';
  const barSlide = useRef(new Animated.Value(barHidden ? 1 : 0)).current;
  useEffect(() => {
    requestAnimationFrame(() => {
      Animated.timing(barSlide, {
        toValue: barHidden ? 1 : 0,
        duration: 300,
        useNativeDriver: true,
      }).start();
    });
  }, [barHidden, barSlide]);

  // Remount the board whenever its measured size changes (rotation, initial
  // landscape launch): adjustsFontSizeToFit caches its fitted size and won't
  // recompute when the cell grows, leaving stale tiny/mid-reflow text. Using
  // onLayout (not useWindowDimensions) keys off the size the board actually
  // gets, which is correct even when window metrics are stale at launch.
  const isWeb = Platform.OS === 'web';
  const [boardKey, setBoardKey] = useState<string | null>(() => (isWeb ? 'web' : null));
  const boardKeyRef = useRef<string | null>(isWeb ? 'web' : null);

  // Keep the board fully rendered behind an opaque cover while its native
  // text layout settles. An opacity-zero parent can suppress TextLayout events
  // on iOS and deadlock the reveal; a cover lets layout complete normally
  // without exposing intermediate font sizes.
  const revealCoverOpacity = useRef(new Animated.Value(1)).current;
  const revealedRef = useRef(false);
  const onBoardVisibleRef = useRef(onBoardVisible);
  onBoardVisibleRef.current = onBoardVisible;
  const handleBoardReady = useCallback(() => {
    if (revealedRef.current) return;
    revealedRef.current = true;
    Animated.timing(revealCoverOpacity, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) onBoardVisibleRef.current?.();
    });
  }, [revealCoverOpacity]);

  return (
    <View style={styles.screen}>
      <View
        style={styles.boardWrap}
        onLayout={isWeb ? undefined : (e => {
          const { width, height } = e.nativeEvent.layout;
          const key = `${Math.round(width)}x${Math.round(height)}`;
          if (boardKeyRef.current !== null && boardKeyRef.current !== key) {
            revealedRef.current = false;
            revealCoverOpacity.setValue(1);
          }
          boardKeyRef.current = key;
          setBoardKey(key);
        })}
      >
        {boardKey !== null && (
          <Board
            key={isWeb ? undefined : boardKey}
            board={board}
            burnedClueIds={state.burnedClueIds}
            locked={locked}
            onSelectClue={onSelectClue}
            onCellRect={onCellRect}
            onSkipClue={onSkipClue}
            boardAnimKey={boardAnimKey}
            onReady={handleBoardReady}
          />
        )}
      </View>
      <Animated.View
        style={[
          styles.playerBarWrap,
          {
            transform: [
              {
                translateY: barSlide.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 8 + PLAYER_BLOCK_HEIGHT],
                }),
              },
            ],
            opacity: barSlide.interpolate({
              inputRange: [0, 1],
              outputRange: [1, 0],
            }),
          },
        ]}
      >
        <PlayerHeader
          players={Object.values(state.players)}
          currentTurnPlayerId={isFinalWager ? null : state.currentTurnPlayerId}
          localPlayerId={localPlayerId}
          disconnectedPlayerId={disconnectedPlayerId}
          promotingPlayerId={promotingPlayerId}
          judgingPlayerId={judgingPlayerId}
          buzzes={state.buzzes}
          showReactionTimes={state.status === 'REVEAL' && !isFinalWager}
          animationsEnabled={animationsEnabled}
          finalWager={isFinalWager}
        />
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.revealCover,
          { opacity: revealCoverOpacity },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingTop: '2%',
    paddingBottom: 8,
    gap: PLAYER_BAR_HEIGHT + CARD_BOTTOM_MARGIN - (8 + PLAYER_BLOCK_HEIGHT),
  },
  boardWrap: {
    flex: 1,
    marginHorizontal: CARD_H_PAD,
  },
  playerBarWrap: {
    paddingHorizontal: '2%',
  },
  revealCover: {
    zIndex: 100,
    backgroundColor: colors.bg,
  },
});

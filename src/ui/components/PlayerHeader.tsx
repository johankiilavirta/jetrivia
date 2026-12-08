import { StyleSheet, View } from 'react-native';
import type { Buzz, Player } from '../../engine/types';
import { PlayerScoreBlock } from './PlayerScoreBlock';
import { formatReactionTime } from './reactionTime';

export const PLAYER_BAR_HEIGHT = 62;

/** Fixed height of the score blocks, so overlays (the judgement tray) can
 *  sit exactly flush against their top edge. */
export const PLAYER_BLOCK_HEIGHT = 44;

export function sortLocalFirst(players: Player[], localPlayerId?: string): Player[] {
  return localPlayerId
    ? [...players].sort((a, b) =>
        a.id === localPlayerId ? -1 : b.id === localPlayerId ? 1 : 0,
      )
    : players;
}

interface PlayerHeaderProps {
  players: Player[];
  currentTurnPlayerId: string | null;
  localPlayerId?: string | undefined;
  disconnectedPlayerId?: string | null | undefined;
  promotingPlayerId?: string | null | undefined;
  judgingPlayerId?: string | null | undefined;
  buzzes?: Buzz[];
  showReactionTimes?: boolean;
  animationsEnabled?: boolean;
  hideScores?: boolean;
  finalWager?: boolean;
}

export function PlayerHeader({ players, currentTurnPlayerId, localPlayerId, disconnectedPlayerId, promotingPlayerId, judgingPlayerId, buzzes = [], showReactionTimes = false, animationsEnabled = true, hideScores = false, finalWager = false }: PlayerHeaderProps) {
  const highlightId = judgingPlayerId ?? currentTurnPlayerId;

  return (
    <View style={styles.row}>
      {sortLocalFirst(players, localPlayerId).map(player => {
        const buzz = buzzes.find(attempt => attempt.playerId === player.id);
        return (
          <PlayerScoreBlock
            key={player.id}
            name={player.name}
            score={player.score}
            activeTurn={player.id === highlightId}
            disconnected={player.id === disconnectedPlayerId}
            promoting={player.id === promotingPlayerId}
            reactionTimeLabel={
              buzz?.reactionMs != null
                ? formatReactionTime(buzz.reactionMs, buzz.earlyBuzz)
                : undefined
            }
            showReactionTime={showReactionTimes}
            animationsEnabled={animationsEnabled}
            hideScore={hideScores}
            finalWager={finalWager}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    width: '100%',
    height: PLAYER_BLOCK_HEIGHT,
    gap: 8,
  },
});

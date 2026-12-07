import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { GameState } from '../../engine/types';
import type { MatchResult } from '../../session/matchHistory';
import { ScoreChart } from '../components/ScoreChart';
import { colors, type as typeTokens } from '../theme/tokens';

const PLAYER_COLORS = ['#5B8DEF', '#E8A035'];

export interface GameOverScreenProps {
  players: GameState['players'];
  finalWagers?: GameState['finalWagers'];
  recentMatches?: MatchResult[] | undefined;
  onMainMenu: () => void;
}

export function GameOverScreen({
  players,
  finalWagers,
  recentMatches,
  onMainMenu,
}: GameOverScreenProps) {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const sorted = Object.values(players).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const totalFirstBuzzes = sorted.reduce((sum, p) => sum + (p.firstBuzzCount ?? 0), 0);
  const colorByName = new Map(sorted.map((p, i) => [p.name, PLAYER_COLORS[i % PLAYER_COLORS.length]!]));
  const chartPlayers = sorted.map((p, i) => ({
    name: p.name,
    color: PLAYER_COLORS[i % PLAYER_COLORS.length]!,
    scores: p.scoreHistory,
  }));
  const landscape = windowWidth > windowHeight;
  const contentW = Math.min(windowWidth - 48, landscape ? 600 : 400);
  const chartW = landscape ? Math.round(contentW * 0.5) : contentW;

  return (
    <View style={styles.overlay}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Return to main menu"
            onPress={onMainMenu}
            style={({ pressed }) => [
              styles.mainMenuButton,
              pressed && styles.mainMenuButtonPressed,
            ]}
          >
            <Text style={styles.mainMenuText}>← MAIN MENU</Text>
          </Pressable>
        </View>
        <View style={styles.mainContent}>
          <Text style={styles.title}>GAME OVER</Text>
          <View style={[landscape ? styles.row : undefined, { width: landscape ? contentW : undefined }]}>
            <View style={landscape ? styles.playersCol : undefined}>
              {sorted.map((p, i) => {
                const total = p.correct + p.incorrect;
                const pct = total > 0 ? Math.round((p.correct / total) * 100) : 0;
                const buzzCount = p.buzzCount ?? 0;
                const avgReactionMs = buzzCount > 0 ? Math.round((p.reactionMsTotal ?? 0) / buzzCount) : null;
                const firstBuzzPct = totalFirstBuzzes > 0 ? Math.round(((p.firstBuzzCount ?? 0) / totalFirstBuzzes) * 100) : 0;
                return (
                  <View key={p.id} style={styles.playerRow}>
                    <View style={styles.nameRow}>
                      <View style={[styles.colorDot, { backgroundColor: PLAYER_COLORS[i % PLAYER_COLORS.length] }]} />
                      <Text style={styles.score}>
                        {p.name}: ${(p.score ?? 0).toLocaleString()}
                      </Text>
                    </View>
                    <Text style={styles.stats}>
                      {p.correct} correct · {p.incorrect} incorrect · {pct}% correctness
                    </Text>
                    {buzzCount > 0 && (
                      <Text style={styles.stats}>
                        {firstBuzzPct}% buzzed first · {avgReactionMs}ms average reaction
                      </Text>
                    )}
                    {finalWagers?.[p.id] != null && (
                      <Text style={styles.stats}>
                        ${finalWagers[p.id]!.toLocaleString()} final wager
                      </Text>
                    )}
                  </View>
                );
              })}
            </View>
            <ScoreChart players={chartPlayers} width={chartW} height={160} />
          </View>
          {recentMatches != null && recentMatches.length > 0 && (
            <View style={styles.historyWrap}>
              <Text style={styles.historyLabel}>LAST 5 GAMES</Text>
              <View style={styles.historyRow}>
                {recentMatches.slice(0, 5).reverse().map(m => {
                  const tie = m.winnerNames.length !== 1;
                  const winner = m.winnerNames[0];
                  const initialColor = tie
                    ? 'rgba(255,255,255,0.5)'
                    : colorByName.get(winner!) ?? 'rgba(255,255,255,0.5)';
                  const initial = tie ? '–' : winner!.trim().charAt(0).toUpperCase();
                  return (
                    <View key={m.id} style={styles.historyChip}>
                      <Text style={[styles.historyChipText, { color: initialColor }]}>{initial}</Text>
                    </View>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.bg,
    zIndex: 10000,
  },
  scroll: {
    flex: 1,
    width: '100%',
  },
  content: {
    flexGrow: 1,
  },
  topBar: {
    width: '100%',
    alignItems: 'flex-start',
    paddingTop: 8,
    paddingLeft: 8,
  },
  mainContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 32,
  },
  title: {
    fontFamily: typeTokens.board,
    fontSize: 36,
    color: colors.boardValue,
    marginBottom: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  playersCol: {
    flex: 5,
    justifyContent: 'center',
  },
  playerRow: {
    marginVertical: 8,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 8,
  },
  score: {
    fontFamily: typeTokens.ui700,
    fontSize: 20,
    color: '#fff',
  },
  stats: {
    fontFamily: typeTokens.ui500,
    fontSize: 14,
    color: 'rgba(255,255,255,0.6)',
    marginTop: 2,
  },
  historyWrap: {
    marginTop: 24,
    alignItems: 'center',
  },
  historyLabel: {
    fontFamily: typeTokens.ui500,
    fontSize: 12,
    letterSpacing: 1,
    color: 'rgba(255,255,255,0.6)',
  },
  historyRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  historyChip: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyChipText: {
    fontFamily: typeTokens.ui700,
    fontSize: 16,
  },
  mainMenuButton: {
    padding: 8,
  },
  mainMenuButtonPressed: {
    opacity: 0.55,
  },
  mainMenuText: {
    fontFamily: typeTokens.ui500,
    fontSize: 16,
    letterSpacing: 0.8,
    color: colors.gold,
  },
});

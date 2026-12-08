const APP_BACKGROUND = '#0D0D0D';
const APP_BACKGROUND_TRANSPARENT = 'rgba(13,13,13,0)';

export const colors = {
  background: APP_BACKGROUND,
  backgroundTransparent: APP_BACKGROUND_TRANSPARENT,
  bg: APP_BACKGROUND,
  cell: '#111A63',
  cellBurned: '#0A102E',
  cellRecessed: '#0F1440',
  cellFinal: '#1B1B22',
  cellFinalRecessed: '#141419',
  gold: '#E5B20D',
  boardValue: '#DA9D5C',
  goldBright: '#FFCC00',
  /** Grid line color between cells — same as the app background, so the
   *  lines read as the background showing through, not a second black. */
  grid: APP_BACKGROUND,
  activeOutline: '#2E5BFF',
  categoryText: '#FFFFFF',
  judgeCorrect: '#128A35',
  judgeIncorrect: '#B3231F',
} as const;

export const radius = 1;

export const grid = {
  lineWidth: 2,
} as const;

export const type = {
  board: 'Anton_400Regular',
  ui500: 'Oswald_500Medium',
  ui700: 'Oswald_700Bold',
} as const;

export const shadow = {
  valueText: {
    textShadowColor: 'rgba(0,0,0,0.9)',
    textShadowOffset: { width: 2, height: 3 },
    textShadowRadius: 1,
  },
} as const;

export const burnedValueOpacity = 0.05;

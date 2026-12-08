/** Geometry and timing shared by the native and web activation lights, so the
 *  two renditions can't drift apart. */

export const LIGHT_COUNT = 171;

export const LIGHTS_REST_BOTTOM = 38;

export const FLASH_MS = 330;

export const HOLD_MS = 1000;

export const OFF_OPACITY = 0.15;

/** The strip spans 96% of the clue card, which spans 90% of the screen
 *  (CARD_H_PAD's 5% side insets). */
export const LIGHTS_WIDTH_PCT = 0.96 * 0.9;

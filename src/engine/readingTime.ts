const BASE_MS = 4500;
const PER_CHAR_MS = 14;
const MAX_NOISE_MS = 350;
const CAP_MS = 6000;

export function computeReadingMs(text: string): number {
  const noise = Math.floor(Math.random() * MAX_NOISE_MS);
  return Math.min(CAP_MS, BASE_MS + Math.floor(text.length * PER_CHAR_MS) + noise);
}

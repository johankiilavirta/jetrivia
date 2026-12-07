import { useEffect } from 'react';
import type { Transport } from '../../engine/transport';
import type { GameStatus } from '../../engine/types';
import { lookupSpokenText } from '../../session/ttsCache';

// Lazily resolved best-quality English voice (Premium > Enhanced > default).
let bestVoicePromise: Promise<string | undefined> | null = null;
async function getBestEnglishVoice(): Promise<string | undefined> {
  if (!bestVoicePromise) {
    bestVoicePromise = (async () => {
      try {
        const speech = await import('expo-speech');
        const voices = await speech.getAvailableVoicesAsync();
        const english = voices.filter(v => v.language.startsWith('en'));
        const quality = (v: { quality?: string; identifier: string }) =>
          v.identifier.toLowerCase().includes('premium') ? 2 : v.quality === 'Enhanced' ? 1 : 0;
        english.sort((a, b) => quality(b) - quality(a));
        return english[0]?.identifier;
      } catch {
        return undefined;
      }
    })();
  }
  return bestVoicePromise;
}

export interface ClueNarrationOptions {
  transport: Transport;
  serverPeerId: string;
  localIsHost: boolean;
  textToSpeechEnabled: boolean;
  onTextToSpeechChange: ((enabled: boolean) => void) | undefined;
  status: GameStatus | undefined;
  clueId: number | undefined;
  clueText: string | undefined;
  expandedClueId: number | null;
  gameNumber: number | undefined;
}

/**
 * Drives host-only text-to-speech clue narration and keeps the server's
 * narration toggle in sync when changed mid-game.
 *
 * The server replaces its estimated reading timer when NARRATION_STARTED
 * arrives and opens buzzing only after this device reports completion.
 */
export function useClueNarration({
  transport,
  serverPeerId,
  localIsHost,
  textToSpeechEnabled,
  onTextToSpeechChange,
  status,
  clueId,
  clueText,
  expandedClueId,
  gameNumber,
}: ClueNarrationOptions): void {
  useEffect(() => {
    if (
      !localIsHost ||
      !textToSpeechEnabled ||
      status !== 'CLUE_READING' ||
      clueId == null ||
      clueText == null ||
      expandedClueId !== clueId
    ) return;

    let cancelled = false;
    let started = false;
    let settled = false;
    let speech: typeof import('expo-speech') | null = null;
    const finish = () => {
      if (!started || settled) return;
      settled = true;
      transport.send(serverPeerId, JSON.stringify({
        type: 'NARRATION_FINISHED',
        clueId,
      }));
    };

    void (async () => {
      started = true;
      transport.send(serverPeerId, JSON.stringify({
        type: 'NARRATION_STARTED',
        clueId,
      }));
      try {
        // Load lazily so a stale development client that predates
        // ExpoSpeech can still launch and play with narration disabled.
        speech = await import('expo-speech');
        const [, voiceId] = await Promise.all([speech.stop(), getBestEnglishVoice()]);
        if (cancelled) return;
        const spokenText = gameNumber != null
          ? (lookupSpokenText(gameNumber, clueId) ?? clueText)
          : clueText;
        speech.speak(spokenText, {
          ...(voiceId !== undefined && { voice: voiceId }),
          onDone: finish,
          onStopped: finish,
          onError: finish,
        });
      } catch (error) {
        console.warn('Text to speech is unavailable in this app build', error);
        finish();
        onTextToSpeechChange?.(false);
      }
    })();

    return () => {
      cancelled = true;
      finish();
      void speech?.stop();
    };
  }, [
    clueId,
    clueText,
    expandedClueId,
    gameNumber,
    localIsHost,
    onTextToSpeechChange,
    serverPeerId,
    status,
    textToSpeechEnabled,
    transport,
  ]);

  // Keep the authoritative host setting current when it is changed between
  // clues from the in-game settings sheet.
  useEffect(() => {
    if (!localIsHost) return;
    transport.send(serverPeerId, JSON.stringify({
      type: 'SET_NARRATION_ENABLED',
      enabled: textToSpeechEnabled,
    }));
  }, [localIsHost, serverPeerId, textToSpeechEnabled, transport]);
}

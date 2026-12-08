import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { clampConnectionMode, isConnectionModeAvailable } from '../connectionModes';
import {
  MAX_PLAYER_NAME_LENGTH,
  ONLINE_PLAY_ENABLED,
  PERSISTENCE_ENABLED,
  UI_LAB,
  randomPlayerName,
  relayHostFromConfig,
} from '../../session/appConfig';
import { triggerBuzzFeedback } from '../../session/buzzFeedback';
import {
  importQuestionFile,
  initializeQuestionLibrary,
  type QuestionLibraryInfo,
} from '../../session/questionLibrary';
import {
  loadPlayerName,
  loadPreferredConnectionMode,
  loadTextToSpeechEnabled,
  loadVibrationEnabled,
  savePlayerName,
  savePreferredConnectionMode,
  saveTextToSpeechEnabled,
  saveVibrationEnabled,
  type PreferredConnectionMode,
} from '../../session/sessionStore';
import { initializeTtsCache } from '../../session/ttsCache';

export interface AppPreferences {
  playerName: string;
  setPlayerName: (name: string) => void;
  connectionMode: PreferredConnectionMode;
  setConnectionMode: (mode: PreferredConnectionMode) => void;
  onlinePlayEnabled: boolean;
  relayHost: string;
  setRelayHost: (host: string) => void;
  relayPort: string;
  setRelayPort: (port: string) => void;
  vibrationEnabled: boolean;
  setVibrationEnabled: (enabled: boolean) => void;
  textToSpeechEnabled: boolean;
  setTextToSpeechEnabled: (enabled: boolean) => void;
  animationsEnabled: boolean;
  setAnimationsEnabled: (enabled: boolean) => void;
  visibleCategories: number;
  setVisibleCategories: (n: number) => void;
  questionLibrary: QuestionLibraryInfo | null;
  questionImportStatus: string | null;
  importQuestions: () => void;
}

export const AppPreferencesContext = createContext<AppPreferences | null>(null);

export interface UseAppPreferencesOptions {
  /** Called after a new question library is successfully imported. */
  onQuestionLibraryImported?: () => void;
}

const IS_WEB = Platform.OS === 'web';

export function useAppPreferencesState(options?: UseAppPreferencesOptions): AppPreferences {
  const [playerName, setPlayerNameState] = useState('');
  const [connectionMode, setConnectionModeState] = useState<PreferredConnectionMode>(
    IS_WEB || ONLINE_PLAY_ENABLED ? 'online' : 'bluetooth',
  );
  const [relayHost, setRelayHost] = useState(relayHostFromConfig);
  const [relayPort, setRelayPort] = useState('8787');
  const [vibrationEnabled, setVibrationEnabledState] = useState(false);
  const vibrationPreferenceChangedRef = useRef(false);
  const [textToSpeechEnabled, setTextToSpeechEnabledState] = useState(false);
  const textToSpeechPreferenceChangedRef = useRef(false);
  const [animationsEnabled, setAnimationsEnabled] = useState(true);
  const [visibleCategories, setVisibleCategories] = useState(6);
  const [questionLibrary, setQuestionLibrary] = useState<QuestionLibraryInfo | null>(null);
  const [questionImportStatus, setQuestionImportStatus] = useState<string | null>(null);

  const onQuestionLibraryImportedRef = useRef(options?.onQuestionLibraryImported);
  onQuestionLibraryImportedRef.current = options?.onQuestionLibraryImported;

  const setPlayerName = useCallback((name: string) => {
    const cappedName = name.slice(0, MAX_PLAYER_NAME_LENGTH);
    setPlayerNameState(cappedName);
    if (PERSISTENCE_ENABLED) void savePlayerName(cappedName);
  }, []);

  const setConnectionMode = useCallback((mode: PreferredConnectionMode) => {
    const allowedMode = clampConnectionMode(mode, ONLINE_PLAY_ENABLED, IS_WEB);
    setConnectionModeState(allowedMode);
    if (PERSISTENCE_ENABLED) void savePreferredConnectionMode(allowedMode);
  }, []);

  const setVibrationEnabled = useCallback((enabled: boolean) => {
    vibrationPreferenceChangedRef.current = true;
    setVibrationEnabledState(enabled);
    if (PERSISTENCE_ENABLED) void saveVibrationEnabled(enabled);
    // Enabling doubles as a hardware check, so players know before the next
    // clue whether their phone is actually producing feedback.
    if (enabled) void triggerBuzzFeedback();
  }, []);

  const setTextToSpeechEnabled = useCallback((enabled: boolean) => {
    textToSpeechPreferenceChangedRef.current = true;
    setTextToSpeechEnabledState(enabled);
    if (PERSISTENCE_ENABLED) void saveTextToSpeechEnabled(enabled);
  }, []);

  const importQuestions = useCallback(() => {
    setQuestionImportStatus('Reading and indexing…');
    void importQuestionFile().then(info => {
      if (!info) {
        setQuestionImportStatus(null);
        return;
      }
      setQuestionLibrary(info);
      onQuestionLibraryImportedRef.current?.();
      setQuestionImportStatus(`${info.gameCount.toLocaleString()} games ready`);
    }).catch((error: unknown) => {
      setQuestionImportStatus(error instanceof Error ? error.message : 'Could not load that question file');
    });
  }, []);

  // Hydrate persisted player preferences and question library on launch.
  useEffect(() => {
    if (!PERSISTENCE_ENABLED || UI_LAB) return;
    let stale = false;
    void (async () => {
      try { initializeTtsCache(); } catch {}
      const [name, preferredMode, savedVibration, savedTextToSpeech, library] = await Promise.all([
        loadPlayerName(),
        loadPreferredConnectionMode(),
        loadVibrationEnabled(),
        loadTextToSpeechEnabled(),
        initializeQuestionLibrary(),
      ]);
      if (stale) return;
      if (name) {
        const cappedName = name.slice(0, MAX_PLAYER_NAME_LENGTH);
        setPlayerNameState(cappedName);
        if (cappedName !== name) void savePlayerName(cappedName);
      } else {
        const fallbackName = randomPlayerName();
        setPlayerNameState(fallbackName);
        void savePlayerName(fallbackName);
      }
      setQuestionLibrary(library);
      if (preferredMode && isConnectionModeAvailable(preferredMode, ONLINE_PLAY_ENABLED, IS_WEB)) {
        setConnectionModeState(preferredMode);
      }
      // Do not let a slow storage read overwrite a toggle made while startup
      // hydration was still running.
      if (savedVibration != null && !vibrationPreferenceChangedRef.current) {
        setVibrationEnabledState(savedVibration);
      }
      if (savedTextToSpeech != null && !textToSpeechPreferenceChangedRef.current) {
        setTextToSpeechEnabledState(savedTextToSpeech);
      }
    })();
    return () => { stale = true; };
  }, []);

  return useMemo<AppPreferences>(
    () => ({
      playerName,
      setPlayerName,
      connectionMode,
      setConnectionMode,
      onlinePlayEnabled: ONLINE_PLAY_ENABLED,
      relayHost,
      setRelayHost,
      relayPort,
      setRelayPort,
      vibrationEnabled,
      setVibrationEnabled,
      textToSpeechEnabled,
      setTextToSpeechEnabled,
      animationsEnabled,
      setAnimationsEnabled,
      visibleCategories,
      setVisibleCategories,
      questionLibrary,
      questionImportStatus,
      importQuestions,
    }),
    [
      playerName,
      setPlayerName,
      connectionMode,
      setConnectionMode,
      relayHost,
      relayPort,
      vibrationEnabled,
      setVibrationEnabled,
      textToSpeechEnabled,
      setTextToSpeechEnabled,
      animationsEnabled,
      visibleCategories,
      questionLibrary,
      questionImportStatus,
      importQuestions,
    ],
  );
}

interface AppPreferencesProviderProps {
  value: AppPreferences;
  children: ReactNode;
}

export function AppPreferencesProvider({ value, children }: AppPreferencesProviderProps) {
  return (
    <AppPreferencesContext.Provider value={value}>
      {children}
    </AppPreferencesContext.Provider>
  );
}

export function useAppPreferences(): AppPreferences {
  const preferences = useContext(AppPreferencesContext);
  if (!preferences) {
    throw new Error('useAppPreferences must be used within an AppPreferencesProvider');
  }
  return preferences;
}

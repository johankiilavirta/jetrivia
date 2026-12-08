import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardDefinition } from '../../../data/boardTypes';
import { loadGameIndex, loadGameInfo, type GameData, type GameInfo } from '../../../data/gameLoader';
import { sanitizeText } from '../../../engine/sanitizeText';
import { DEFAULT_RELAY_HOST } from '../../../session/relayDefaults';
import { relayUrls } from '../../../session/relayUrl';
import type { SessionMode } from '../../../session/sessionProvider';
import { demoBoard } from '../../fixtures/board';

const LOBBY_VALUES = [200, 400, 600, 800, 1000] as const;

export interface LobbyCategoryPreview {
  name: string;
  clueCount: number;
}

export interface UseLobbyGameInfoOptions {
  isHost: boolean;
  gameId: string | undefined;
  onGameIdChange: ((id: string) => void) | undefined;
  resumeBoard: GameData | null | undefined;
  sessionMode: SessionMode | undefined;
  relayHost: string | undefined;
  relayPort: string | undefined;
  visibleCategories: number | undefined;
}

export interface LobbyGameInfoState {
  fallbackGameId: number;
  getCachedGameInfo: (gameNumber: number) => GameInfo | null;
  round1Categories: LobbyCategoryPreview[] | null;
  round2Categories: LobbyCategoryPreview[] | null;
  airDate: string | null;
  seasonNumber: number | null;
  gameInfoStatus: 'idle' | 'loading' | 'not-found';
  realBoard: BoardDefinition | null;
  lobbyBoard: BoardDefinition;
}

export function useLobbyGameInfo({
  isHost,
  gameId,
  onGameIdChange,
  resumeBoard,
  sessionMode,
  relayHost,
  relayPort,
  visibleCategories,
}: UseLobbyGameInfoOptions): LobbyGameInfoState {
  const [round1Categories, setRound1Categories] = useState<LobbyCategoryPreview[] | null>(null);
  const [round2Categories, setRound2Categories] = useState<LobbyCategoryPreview[] | null>(null);
  const [airDate, setAirDate] = useState<string | null>(null);
  const [seasonNumber, setSeasonNumber] = useState<number | null>(null);
  const [gameInfoStatus, setGameInfoStatus] = useState<'idle' | 'loading' | 'not-found'>('idle');
  const completeGameCacheRef = useRef(new Map<number, GameInfo | null>());

  const getCachedGameInfo = useCallback((gameNumber: number) => {
    const cached = completeGameCacheRef.current;
    if (cached.has(gameNumber)) return cached.get(gameNumber) ?? null;
    const info = loadGameInfo(gameNumber);
    cached.set(gameNumber, info);
    return info;
  }, []);

  const fallbackGameIdRef = useRef<number | null>(null);
  const randomGameAssignedRef = useRef(false);
  if (fallbackGameIdRef.current == null) {
    const index = loadGameIndex();
    const max = index.totalGames;
    const min = max >= 7500 ? 7500 : 1;
    fallbackGameIdRef.current = max > 0
      ? min + Math.floor(Math.random() * (max - min + 1))
      : 0;
  }
  const fallbackGameId = fallbackGameIdRef.current;

  // Resolve the random choice once for the host. Keeping it in the shared
  // gameId state makes the number visible in settings and ensures START uses
  // the same game that the lobby preview loaded.
  useEffect(() => {
    if (!isHost || gameId || randomGameAssignedRef.current) return;
    randomGameAssignedRef.current = true;
    onGameIdChange?.(String(fallbackGameId));
  }, [fallbackGameId, gameId, isHost, onGameIdChange]);

  useEffect(() => {
    if (resumeBoard) {
      const categories = (round: GameData['round1']) => round.map(category => ({
        name: sanitizeText(category.name),
        clueCount: category.clues.length,
      }));
      setRound1Categories(categories(resumeBoard.round1));
      setRound2Categories(categories(resumeBoard.round2));
      setAirDate(resumeBoard.airDate);
      setSeasonNumber(null);
      setGameInfoStatus('idle');
      return;
    }

    const resolvedId = (!gameId || !/^\d+$/.test(gameId) || Number(gameId) < 0)
      ? String(fallbackGameId)
      : gameId;

    if (resolvedId !== gameId) {
      const info = loadGameInfo(Number(resolvedId));
      if (info) {
        setRound1Categories(info.round1 ?? null);
        setRound2Categories(info.round2 ?? null);
        setAirDate(info.airDate ?? null);
        setSeasonNumber(info.season ?? null);
      } else {
        setRound1Categories(null);
        setRound2Categories(null);
        setAirDate(null);
        setSeasonNumber(null);
      }
      setGameInfoStatus('idle');
      return;
    }

    setGameInfoStatus('loading');
    const timer = setTimeout(async () => {
      const applyInfo = (data: GameInfo) => {
        setRound1Categories(data.round1?.map(category => ({
          ...category,
          name: sanitizeText(category.name),
        })) ?? null);
        setRound2Categories(data.round2?.map(category => ({
          ...category,
          name: sanitizeText(category.name),
        })) ?? null);
        setAirDate(data.airDate ?? null);
        setSeasonNumber(data.season ?? null);
        setGameInfoStatus(data.round1 ? 'idle' : 'not-found');
      };

      if (sessionMode === 'bluetooth' || sessionMode === 'nearby') {
        const info = loadGameInfo(Number(gameId));
        if (info) applyInfo(info);
        else {
          setRound1Categories(null); setRound2Categories(null);
          setAirDate(null); setSeasonNumber(null);
          setGameInfoStatus('not-found');
        }
        return;
      }

      try {
        const base = relayUrls(relayHost ?? DEFAULT_RELAY_HOST, relayPort ?? '8787').http;
        const res = await fetch(`${base}/game-info/${gameId}`);
        if (!res.ok) {
          setRound1Categories(null); setRound2Categories(null);
          setAirDate(null); setSeasonNumber(null);
          setGameInfoStatus('not-found'); return;
        }
        applyInfo(await res.json() as GameInfo);
      } catch {
        setRound1Categories(null); setRound2Categories(null);
        setAirDate(null); setSeasonNumber(null);
        setGameInfoStatus('not-found');
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [fallbackGameId, gameId, relayHost, relayPort, resumeBoard, sessionMode]);

  const realBoard = useMemo((): BoardDefinition | null => {
    if (!round1Categories || round1Categories.length === 0) return null;
    const count = Math.min(round1Categories.length, visibleCategories ?? 6);
    return {
      categories: round1Categories.slice(0, count).map((cat, col) => {
        const missing = Math.max(0, 5 - cat.clueCount);
        const suffix = missing === 0 ? '' : missing === 1 ? '*' : `*${missing}`;
        return {
          name: cat.name + suffix,
          clues: LOBBY_VALUES.map((value, row) => ({
            id: col * 5 + row,
            value,
          })),
        };
      }),
    };
  }, [round1Categories, visibleCategories]);

  const lobbyBoard = realBoard ?? demoBoard;

  return {
    fallbackGameId,
    getCachedGameInfo,
    round1Categories,
    round2Categories,
    airDate,
    seasonNumber,
    gameInfoStatus,
    realBoard,
    lobbyBoard,
  };
}

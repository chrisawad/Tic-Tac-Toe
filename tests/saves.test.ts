import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultPlayers } from '../src/game';
import { loadDifficulty, loadProfiles, preferences, saveMatch, savedMode, type SavedGame } from '../src/saves';

const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('reads existing matches and preferences without mixing AI and local play', () => {
  const game: SavedGame = {
    match: { players: defaultPlayers, moves: [0, 4], playedScores: [1, 0, 0], round: 2 },
    difficulty: 'hard',
  };
  data.set('ttt:match:ai', JSON.stringify(game));
  data.set('ttt:sound', 'false');
  data.set('ttt:default-vanish', 'true');
  expect(preferences.sound.load()).toBe(false);
  expect(preferences.vanish.load()).toBe(true);
  expect(savedMode('ai')).toEqual(game);
  expect(savedMode('local')).toBeNull();
  const vanish = { ...game.match, moves: [0, 4, 1, 2, 6, 7], vanished: 2 };
  saveMatch('local', { match: vanish, difficulty: 'medium' });
  expect(savedMode('local')?.match).toEqual(vanish);
  expect(savedMode('ai')).toEqual(game);
});

it('ignores corrupt matches, settings and profiles independently', () => {
  data.set('ttt:match:ai', '{');
  data.set('ttt:match:local', JSON.stringify({ match: {}, difficulty: 'medium' }));
  data.set('ttt:difficulty', '"expert"');
  data.set('ttt:profiles:local', JSON.stringify([{ name: 'Ari', color: 'gold' }, { name: 'Jo', color: 'unknown' }]));
  expect(savedMode('ai')).toBeNull();
  expect(savedMode('local')).toBeNull();
  expect(loadDifficulty()).toBe('medium');
  expect(loadProfiles('local', false)).toEqual([{ name: 'Ari', color: 'gold' }, defaultPlayers[1]]);
});

it('uses defaults and tolerates blocked browser storage', () => {
  const deny = () => { throw new DOMException('Blocked', 'SecurityError'); };
  vi.stubGlobal('localStorage', { getItem: deny, setItem: deny });
  expect(loadProfiles('ai', false)).toEqual(defaultPlayers);
  expect(preferences.sound.load()).toBe(true);
  expect(preferences.vanish.load()).toBe(false);
  expect(() => preferences.sound.save(false)).not.toThrow();
});

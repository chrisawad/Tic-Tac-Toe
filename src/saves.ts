import {
  defaultPlayers, difficulties, isPlayer, restoreMatch,
  type Difficulty, type Match, type Mode, type Player,
} from './game';

type OfflineMode = Exclude<Mode, 'online'>;
export type SavedGame = { match: Match; difficulty: Difficulty };

function read(key: string): unknown {
  try { return JSON.parse(localStorage.getItem('ttt:' + key) ?? 'null'); }
  catch { return null; }
}

function save(key: string, value: unknown) {
  try { localStorage.setItem('ttt:' + key, JSON.stringify(value)); }
  catch { /* The current game can continue without persistent storage. */ }
}

function isDifficulty(value: unknown): value is Difficulty {
  return difficulties.some(level => level === value);
}

export function savedMode(mode: OfflineMode): SavedGame | null {
  const saved = read('match:' + mode);
  if (!saved || typeof saved !== 'object' || !('match' in saved) || !('difficulty' in saved)) return null;
  const match = restoreMatch(saved.match);
  return match && isDifficulty(saved.difficulty) ? { match, difficulty: saved.difficulty } : null;
}

export function saveMatch(mode: OfflineMode, game: SavedGame) {
  save('match:' + mode, game);
}

export function loadProfiles(mode: Mode, guest: boolean): [Player, Player] {
  const profiles = read('profiles:' + mode);
  const [first, second] = Array.isArray(profiles) ? profiles : [];
  return [
    isPlayer(first) ? first : { ...defaultPlayers[0], color: guest ? 'mint' : 'violet' },
    isPlayer(second) ? second : defaultPlayers[1],
  ];
}

export function saveProfiles(mode: Mode, players: [Player, Player]) {
  save('profiles:' + mode, players);
}

export function loadDifficulty(): Difficulty {
  const value = read('difficulty');
  return isDifficulty(value) ? value : 'medium';
}

export function saveDifficulty(level: Difficulty) {
  save('difficulty', level);
}

export const preferences = {
  sound: {
    load: () => read('sound') !== false,
    save: (enabled: boolean) => save('sound', enabled),
  },
  vanish: {
    load: () => read('default-vanish') === true,
    save: (enabled: boolean) => save('default-vanish', enabled),
  },
  watch(onSound: () => void, onVariant: () => void) {
    window.addEventListener('storage', event => {
      if (event.key === 'ttt:sound' || event.key === null) onSound();
      if (event.key === 'ttt:default-vanish' || event.key === null) onVariant();
    });
  },
};

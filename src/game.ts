export const palette = {
  coral: '#ff7487',
  orange: '#ffad66',
  gold: '#ffd36e',
  mint: '#6ce8bc',
  blue: '#7eb7ff',
  violet: '#ad98ff',
  orchid: '#df9bff',
} as const;

export type Color = keyof typeof palette;
export type PlayerIndex = 0 | 1;
export type Mark = 'X' | 'O';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type Mode = 'ai' | 'local' | 'online';
export type Player = { name: string; color: Color };
export type Result = { mark: Mark; line: readonly number[] } | { mark: null };
type Score = [number, number, number];
type Board = (Mark | null)[];

export interface Round {
  round: number;
  /** Occupied squares in placement order, oldest first. */
  moves: number[];
  /** Number of discarded marks in Vanish Mode. Classic rounds omit this field. */
  vanished?: number;
  playedScores: Score;
}
export interface Match extends Round {
  players: [Player, Player];
}

const lines = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
] as const;

export const difficulties = ['easy', 'medium', 'hard'] as const;
export const defaultPlayers: [Player, Player] = [
  { name: 'Player 1', color: 'violet' },
  { name: 'Player 2', color: 'mint' },
];

export function player(name: string, color: Color, fallback: string): Player {
  return { name: name.trim().slice(0, 20) || fallback, color };
}

export function isPlayer(value: unknown): value is Player {
  if (!value || typeof value !== 'object' || !('name' in value) || !('color' in value)) return false;
  const { name, color } = value;
  return typeof name === 'string' && name.trim() !== '' && name.length <= 20
    && typeof color === 'string' && Object.hasOwn(palette, color);
}

export function createRound(vanish = false): Round {
  return { round: 1, moves: [], playedScores: [0, 0, 0], ...(vanish && { vanished: 0 }) };
}

export function createMatch(players: [Player, Player], vanish = false): Match {
  return { players, ...createRound(vanish) };
}

export function markFor(match: Round, index: PlayerIndex): Mark {
  return index === (match.round - 1) % 2 ? 'X' : 'O';
}

export function playerFor(match: Round, mark: Mark): PlayerIndex {
  return markFor(match, 0) === mark ? 0 : 1;
}

export function moveCount(match: Round): number {
  return (match.vanished ?? 0) + match.moves.length;
}

export function vanishingCell(match: Round): number | undefined {
  if (match.vanished !== undefined && match.moves.length === 6) return match.moves[0];
}

export function turn(match: Round): Mark {
  return moveCount(match) % 2 === 0 ? 'X' : 'O';
}

export function boardFor(match: Round): Board {
  const board: Board = Array(9).fill(null);
  match.moves.forEach((cell, i) => { board[cell] = (i + (match.vanished ?? 0)) % 2 === 0 ? 'X' : 'O'; });
  return board;
}

export function resultFor(board: readonly (Mark | null)[]): Result | null {
  for (const line of lines) {
    const [a, b, c] = line;
    const mark = board[a];
    if (mark && mark === board[b] && mark === board[c]) return { mark, line };
  }
  return board.every(Boolean) ? { mark: null } : null;
}

function place<T extends Round>(match: T, index: number): T {
  if (vanishingCell(match) !== undefined) {
    return { ...match, moves: [...match.moves.slice(1), index], vanished: match.vanished! + 1 };
  }
  return { ...match, moves: [...match.moves, index] };
}

export function move<T extends Round>(match: T, index: number, actor: PlayerIndex): T | null {
  if (!Number.isInteger(index) || index < 0 || index > 8 || match.moves.includes(index)
    || actor !== playerFor(match, turn(match)) || resultFor(boardFor(match))) return null;
  return place(match, index);
}

export function scoresFor(match: Round): Score {
  const scores: Score = [...match.playedScores];
  const result = resultFor(boardFor(match));
  if (result) scores[result.mark ? playerFor(match, result.mark) : 2]++;
  return scores;
}

export function nextRound<T extends Round>(match: T): T {
  if (!resultFor(boardFor(match))) return match;
  return { ...match, ...createRound(match.vanished !== undefined), round: match.round + 1, playedScores: scoresFor(match) };
}

export function isRound(value: unknown): value is Round {
  if (!value || typeof value !== 'object') return false;
  const saved = value as Round;
  if (!Number.isSafeInteger(saved.round) || saved.round < 1
    || !Array.isArray(saved.moves) || saved.moves.length > 9
    || !Array.isArray(saved.playedScores) || saved.playedScores.length !== 3
    || !saved.playedScores.every(score => Number.isSafeInteger(score) && score >= 0)
    || saved.playedScores.reduce((sum, score) => sum + score, 0) !== saved.round - 1) return false;
  if (saved.vanished !== undefined) {
    if (!Number.isSafeInteger(saved.vanished) || saved.vanished < 0 || !Number.isSafeInteger(moveCount(saved))
      || saved.moves.length > 6 || (saved.vanished > 0 && saved.moves.length !== 6)
      || new Set(saved.moves).size !== saved.moves.length
      || !saved.moves.every(cell => Number.isInteger(cell) && cell >= 0 && cell < 9)) return false;
    // The side about to play cannot already have won on its previous turn.
    const board = boardFor(saved);
    return !lines.some(line => line.every(cell => board[cell] === turn(saved)));
  }
  let round: Round = { ...saved, moves: [] };
  for (const cell of saved.moves) {
    const next = move(round, cell, playerFor(round, turn(round)));
    if (!next) return false;
    round = next;
  }
  return true;
}

export function restoreMatch(value: unknown): Match | null {
  if (!value || typeof value !== 'object') return null;
  const saved = value as Match;
  return Array.isArray(saved.players) && saved.players.length === 2 && saved.players.every(isPlayer)
    && isRound(saved) ? saved : null;
}

function freeCells(board: Board) {
  return board.flatMap((mark, index) => mark ? [] : [index]);
}

// Score from the next player's perspective. Vanish boards can repeat indefinitely.
function rate(match: Round, depth: number, alpha: number, beta: number): number {
  const board = boardFor(match);
  const result = resultFor(board);
  if (result?.mark) return -(depth + 1);
  if (result || depth === 0) return 0;
  let best = -Infinity;
  for (const cell of freeCells(board)) {
    best = Math.max(best, -rate(place(match, cell), depth - 1, -beta, -alpha));
    if (best >= beta) break;
    alpha = Math.max(alpha, best);
  }
  return best;
}

export function aiMove(match: Match, difficulty: Difficulty, random = Math.random): number | undefined {
  const board = boardFor(match);
  if (resultFor(board)) return;
  const cells = freeCells(board);
  const choose = (options: number[]) => options[Math.floor(random() * options.length)];
  if (difficulty === 'easy') return choose(cells);
  const depth = difficulty === 'medium' ? 2 : match.vanished === undefined ? cells.length : 8;
  let best = -Infinity;
  let choices: number[] = [];
  for (const cell of cells) {
    const score = -rate(place(match, cell), depth - 1, -Infinity, Infinity);
    if (score > best) { best = score; choices = []; }
    if (score === best) choices.push(cell);
  }
  return choose(choices);
}

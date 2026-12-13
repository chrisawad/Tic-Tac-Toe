import type { gameAudio } from './celebration';
import {
  aiMove, boardFor, move, moveCount, nextRound, playerFor, resultFor, turn,
  type Difficulty, type Match, type PlayerIndex,
} from './game';
import { saveMatch } from './saves';
import { createGameView } from './ui/game-view';
import { createResultDialog } from './ui/result';

export type OnlineOptions = {
  mode: 'online';
  seat: PlayerIndex;
  waiting: boolean;
  connection?: { connected: boolean; syncing: boolean; notice?: string; retryAvailable?: boolean };
};
export type GameOptions = OnlineOptions | { mode: 'ai' | 'local'; difficulty: Difficulty };

type PlayActions = {
  menu(): void;
  moveOnline(cell: number): void;
  rematchOnline(): void;
  retryConnection(): void;
};

export function createPlay(audio: ReturnType<typeof gameAudio>, actions: PlayActions) {
  const view = createGameView(placeMark, actions.retryConnection);
  const resultDialog = createResultDialog({ menu: actions.menu, rematch, win: audio.win });
  let current: { match: Match; options: GameOptions } | undefined;
  let aiTimer: number | undefined;

  function stop() {
    window.clearTimeout(aiTimer);
    resultDialog.reset();
    current = undefined;
  }

  function start(match: Match, options: GameOptions) {
    stop();
    view.start(options);
    update(match, options);
  }

  function update(match: Match, options: GameOptions) {
    const previous = current?.match;
    const newRound = previous && previous.round !== match.round;
    const played = previous && !newRound && moveCount(match) > moveCount(previous);
    if (newRound) resultDialog.reset();
    if (played) audio.place(turn(previous));
    current = { match, options };
    if (options.mode !== 'online') saveMatch(options.mode, { match, difficulty: options.difficulty });
    const board = boardFor(match);
    const result = resultFor(board);
    view.render(match, options, board, result);
    if (newRound) view.focus();
    if (result) {
      const online = options.mode === 'online' ? options : undefined;
      resultDialog.render(match, result, online?.waiting ?? false, online?.connection?.connected ?? true);
      if (played) resultDialog.schedule();
    } else if (options.mode === 'ai' && playerFor(match, turn(match)) === 1) {
      scheduleAI(match, options.difficulty);
    }
  }

  function scheduleAI(match: Match, difficulty: Difficulty) {
    window.clearTimeout(aiTimer);
    aiTimer = window.setTimeout(() => {
      if (current?.match !== match) return;
      const cell = aiMove(match, difficulty);
      const next = cell === undefined ? null : move(match, cell, 1);
      if (next) update(next, current.options);
    }, 375);
  }

  function placeMark(index: number) {
    if (!current) return;
    audio.unlock();
    const { match, options } = current;
    if (options.mode === 'online') return actions.moveOnline(index);
    const actor = options.mode === 'ai' ? 0 : playerFor(match, turn(match));
    const next = move(match, index, actor);
    if (next) update(next, options);
  }

  function rematch() {
    if (!current) return;
    const { match, options } = current;
    if (options.mode !== 'online') return update(nextRound(match), options);
    actions.rematchOnline();
    if (current && current.match.round === match.round) resultDialog.show();
  }

  return {
    start, stop,
    sync(match: Match, options: OnlineOptions) { update(match, options); },
    get match() { return current?.match; },
  };
}

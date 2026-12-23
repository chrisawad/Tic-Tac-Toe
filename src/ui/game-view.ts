import {
  markFor, palette, playerFor, scoresFor, turn, type Color, type Mark, type Match, type PlayerIndex, type Result,
} from '../game';
import type { GameOptions } from '../play';
import { createBoard } from './board';
import { element, markIcon, modeTitles } from './dom';

function showTurnStatus(message: string, playerName?: string) {
  const status = element('turn-status');
  if (playerName) {
    const name = document.createElement('span');
    name.textContent = playerName;
    status.replaceChildren(name, message);
  } else status.textContent = message;
}

function renderPlayers(current: Match, options: GameOptions, active: PlayerIndex | null) {
  element('players').replaceChildren(...current.players.map((profile, index) => {
    const card = document.createElement('div');
    card.className = 'player-card' + (index === active ? ' active' : '');
    card.style.setProperty('--player', palette[profile.color]);
    const mark = markFor(current, index as PlayerIndex);
    const label = document.createElement('span');
    label.className = 'player-label';
    const name = document.createElement('strong');
    name.textContent = profile.name;
    const detail = document.createElement('small');
    detail.textContent = options.mode === 'local' && active !== null ? (index === active ? 'To move' : 'Waiting')
      : options.mode === 'online' && index === options.seat ? 'You'
      : options.mode === 'ai' && index === 1 ? 'Computer'
        : index === active ? 'Up next' : `Plays ${mark}`;
    label.append(name, detail);
    card.append(markIcon(mark), label);
    return card;
  }));
}

function renderScore(current: Match) {
  const [first, second, draws] = scoresFor(current);
  const entries: [string, number, Color?][] = [
    [current.players[0].name, first, current.players[0].color], ['Draws', draws], [current.players[1].name, second, current.players[1].color],
  ];
  element('score').replaceChildren(...entries.map(([name, score, color]) => {
    const entry = document.createElement('div');
    const term = document.createElement('dt');
    const count = document.createElement('dd');
    term.textContent = name;
    count.textContent = String(score);
    if (color) entry.style.setProperty('--player', palette[color]);
    entry.append(term, count);
    return entry;
  }));
}

export function createGameView(place: (cell: number) => void, retryConnection: () => void) {
  const grid = createBoard(place);
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'secondary';
  retry.textContent = 'Try again';
  retry.addEventListener('click', retryConnection);

  function start(options: GameOptions) {
    const back = options.mode === 'online' ? 'Leave room' : 'All modes';
    element('game-back-label').textContent = back;
    element('result-menu').textContent = back;
    const route = element('connection-route');
    route.hidden = options.mode !== 'online';
    route.textContent = '';
    element('game').classList.toggle('local-play', options.mode === 'local');
    element('game-title').textContent = options.mode === 'ai' ? `AI Battle · ${options.difficulty}` : modeTitles[options.mode];
  }

  function render(current: Match, options: GameOptions, board: readonly (Mark | null)[], result: Result | null) {
    const { mode } = options;
    const onlineView = mode === 'online' ? options.connection : undefined;
    const active = playerFor(current, turn(current));
    const winner = result?.mark ? playerFor(current, result.mark) : null;
    element('turn-status').style.setProperty('--moving', palette[current.players[winner ?? active].color]);
    const isMyTurn = (mode === 'local' || active === (mode === 'online' ? options.seat : 0))
      && (!onlineView || (onlineView.connected && !onlineView.syncing));
    const roundCounter = element('round-counter');
    roundCounter.textContent = (current.vanished === undefined ? '' : 'Vanish · ') + `Round ${current.round}`;
    roundCounter.hidden = Boolean(result);
    element('result-button').hidden = !result;
    if (onlineView && (!onlineView.connected || onlineView.notice)) showTurnStatus(onlineView.notice || 'Board saved. Waiting for your opponent to reconnect…');
    else if (onlineView?.syncing) showTurnStatus('Sending your move…');
    else if (winner !== null) showTurnStatus(' wins the round!', current.players[winner].name);
    else if (result) showTurnStatus('The round is a draw.');
    else if (mode === 'online' && isMyTurn) showTurnStatus(`Your turn · ${turn(current)}`);
    else if (mode === 'ai' && active === 1) showTurnStatus('T-3PO is thinking…');
    else showTurnStatus(`’s turn · ${turn(current)}`, current.players[active].name);
    if (onlineView?.retryAvailable) element('turn-status').append(' ', retry);
    renderPlayers(current, options, result ? null : active);
    renderScore(current);
    grid.render(current, board, result, isMyTurn);
  }

  return { start, render, focus: grid.focus };
}

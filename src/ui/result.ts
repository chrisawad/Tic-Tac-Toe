import { winConfetti } from '../celebration';
import { palette, playerFor, type Match, type Result } from '../game';
import { element } from './dom';

export function createResultDialog(actions: { menu(): void; rematch(): void; win(): void }) {
  const dialog = element<HTMLDialogElement>('result-dialog');
  const celebration = winConfetti(element<HTMLCanvasElement>('confetti'));
  let timer: number | undefined;
  let pending = false;
  let winnerColor: string | undefined;

  function show() {
    window.clearTimeout(timer);
    pending = false;
    if (!dialog.open) dialog.showModal();
  }

  function offer() {
    // A player may still be reading help or confirming an action when the round ends.
    if (!pending || document.querySelector('dialog[open]')) return;
    show();
    if (winnerColor) {
      celebration.play(winnerColor);
      actions.win();
    }
  }

  function render(match: Match, result: Result, waiting: boolean, connected: boolean) {
    const winner = result.mark ? match.players[playerFor(match, result.mark)] : null;
    const next = match.players[playerFor(match, 'O')];
    winnerColor = winner ? palette[winner.color] : undefined;
    element('result-trophy').hidden = !winner;
    element('result-draw').hidden = Boolean(winner);
    element('result-title').textContent = winner ? `${winner.name} wins!` : 'It’s a draw!';
    dialog.style.setProperty('--winner', winnerColor ?? '#e5d8ff');
    element('result-detail').textContent = !connected ? 'Both players need to reconnect for a rematch.'
      : waiting ? 'Waiting for your opponent to accept.' : `${next.name} gets X and goes first in the rematch.`;
    element<HTMLButtonElement>('rematch-button').disabled = waiting || !connected;
    element('rematch-label').textContent = waiting ? 'Ready' : 'Rematch';
  }

  function schedule() {
    // Give the winning line time to draw. Opening the result manually consumes this offer.
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      pending = true;
      offer();
    }, 440);
  }

  function reset() {
    window.clearTimeout(timer);
    pending = false;
    celebration.stop();
    if (dialog.open) dialog.close('');
  }

  element('result-button').addEventListener('click', show);
  document.addEventListener('close', () => {
    if (pending) requestAnimationFrame(offer);
  }, true);
  dialog.addEventListener('close', () => {
    celebration.stop();
    const action = dialog.returnValue;
    dialog.returnValue = '';
    if (action === 'menu') actions.menu();
    if (action === 'rematch') actions.rematch();
  });

  return { render, schedule, show, reset };
}

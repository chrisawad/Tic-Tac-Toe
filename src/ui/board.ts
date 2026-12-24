import { palette, playerFor, turn, vanishingCell, type Mark, type Match, type Result } from '../game';
import { element, markIcon } from './dom';

const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };

export function createBoard(placeMark: (cell: number) => void) {
  const boardElement = element('board');
  const strike = element('strike');
  const cells: HTMLButtonElement[] = [];
  let winningLine: readonly number[] | undefined;

  // A touch can synthesize :hover even on a laptop with a mouse attached.
  function setBoardPointer(event: PointerEvent) {
    boardElement.toggleAttribute('data-mouse', event.pointerType === 'mouse');
  }
  boardElement.addEventListener('pointerover', setBoardPointer);
  boardElement.addEventListener('pointerdown', setBoardPointer);

  for (let i = 0; i < 9; i++) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cell';
    cell.addEventListener('click', () => {
      if (cell.getAttribute('aria-disabled') !== 'true') placeMark(i);
    });
    cell.addEventListener('keydown', event => {
      const offset = steps[event.key];
      if (!offset) return;
      event.preventDefault();
      cells[(i + offset + 9) % 9].focus();
    });
    cells.push(cell);
    boardElement.append(cell);
  }

  function updateStrike() {
    if (!winningLine) return;
    const [first, , last] = winningLine;
    const board = boardElement.getBoundingClientRect();
    const start = cells[first].getBoundingClientRect();
    const end = cells[last].getBoundingClientRect();
    if (!start.width) return;
    const x = start.left + start.width / 2 - board.left;
    const y = start.top + start.height / 2 - board.top;
    const dx = end.left + end.width / 2 - board.left - x;
    const dy = end.top + end.height / 2 - board.top - y;
    // Leave the same inset at the edge of a winning cell in every direction.
    const extension = start.width * .4 / Math.max(Math.abs(dx), Math.abs(dy));
    strike.style.setProperty('--left', `${x - dx * extension}px`);
    strike.style.setProperty('--top', `${y - dy * extension}px`);
    strike.style.setProperty('--length', `${Math.hypot(dx, dy) * (1 + 2 * extension)}px`);
    strike.style.setProperty('--angle', `${Math.atan2(dy, dx)}rad`);
  }
  new ResizeObserver(updateStrike).observe(boardElement);

  function render(current: Match, board: readonly (Mark | null)[], result: Result | null, isMyTurn: boolean) {
    const active = playerFor(current, turn(current));
    const expiring = result ? undefined : vanishingCell(current);
    winningLine = result?.mark ? result.line : undefined;
    board.forEach((mark, i) => {
      const cell = cells[i];
      const occupied = mark !== null;
      if (cell.dataset.mark !== (mark ?? '')) {
        if (mark) cell.replaceChildren(markIcon(mark));
        else cell.replaceChildren();
        cell.dataset.mark = mark ?? '';
      }
      const color = mark ? current.players[playerFor(current, mark)].color : current.players[active].color;
      cell.style.setProperty('--player', palette[color]);
      const last = current.moves.at(-1) === i;
      cell.classList.toggle('last', last);
      cell.classList.toggle('winning', Boolean(winningLine?.includes(i)));
      const expires = i === expiring;
      cell.classList.toggle('expiring', expires);
      cell.setAttribute('aria-label', `Square ${i + 1}, ${mark ?? 'empty'}` +
        (last ? ', last move' : '') + (expires ? ', vanishes on this turn' : ''));
      cell.setAttribute('aria-disabled', String(occupied || Boolean(result) || !isMyTurn));
    });
    strike.hidden = !winningLine;
    updateStrike();
  }

  return { render, focus: () => cells[0].focus({ preventScroll: true }) };
}

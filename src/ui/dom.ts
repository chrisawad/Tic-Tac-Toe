import type { Mark, Mode } from '../game';

export function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing game element #${id}`);
  return node as T;
}

export function markIcon(mark: Mark) {
  const icon = document.createElement('i');
  icon.className = 'mark ' + mark.toLowerCase();
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

export const modeTitles: Record<Mode, string> = {
  ai: 'AI Battle',
  local: 'Local PvP',
  online: 'Play Online',
};

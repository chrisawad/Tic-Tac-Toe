import {
  ArrowLeft, ArrowRight, ArrowUpRight, Bot, CircleHelp, Download, Equal, Grid3x3, Link2, Radio, RefreshCw,
  RotateCcw, Settings, Share2, Trophy, UsersRound, createIcons,
} from 'lucide';
import type { gameAudio } from '../celebration';
import { preferences } from '../saves';
import { element } from './dom';

function setupSettings(audio: ReturnType<typeof gameAudio>) {
  const sound = element<HTMLSelectElement>('sound');
  const variant = element<HTMLSelectElement>('default-variant');
  function restoreVariant() {
    variant.value = preferences.vanish.load() ? 'vanish' : 'standard';
  }
  function restoreSound() {
    const enabled = preferences.sound.load();
    sound.value = enabled ? 'on' : 'off';
    audio.enable(enabled);
  }
  restoreVariant();
  restoreSound();
  preferences.watch(restoreSound, restoreVariant);
  variant.addEventListener('change', () => preferences.vanish.save(variant.value === 'vanish'));
  sound.addEventListener('change', () => {
    const enabled = sound.value === 'on';
    audio.enable(enabled);
    if (enabled) { audio.unlock(); audio.place('X'); }
    preferences.sound.save(enabled);
  });
  return () => variant.value === 'vanish';
}

function enableGameLinkCopy(link: HTMLInputElement, button: HTMLElement, status: HTMLElement, copied: string, fallback: string) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = copied;
    } catch {
      link.focus();
      link.select();
      status.textContent = fallback;
    }
  }
  if ('commandForElement' in HTMLButtonElement.prototype) link.addEventListener('command', copy);
  else button.addEventListener('click', copy);
}

function setupSharing() {
  const shareGameDialog = element<HTMLDialogElement>('share-game-dialog');
  const gameLink = element<HTMLInputElement>('share-game-link');
  async function shareGame() {
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url: gameLink.value });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    element('share-game-status').textContent = '';
    shareGameDialog.showModal();
    gameLink.select();
  }
  for (const button of document.querySelectorAll('[data-share-game]')) {
    button.addEventListener('click', shareGame);
  }
  enableGameLinkCopy(gameLink, element('copy-game-link'), element('share-game-status'), 'Game link copied.', 'Copy the selected link.');
  const installLink = element<HTMLInputElement>('install-game-link');
  installLink.value = gameLink.value;
  installLink.addEventListener('focus', () => installLink.select());
  enableGameLinkCopy(installLink, element('copy-install-link'), element('install-copy-status'),
    'Link copied.', 'Use your device’s Copy command to copy the selected link.');
  return gameLink.value;
}

export function setupToolbar(audio: ReturnType<typeof gameAudio>) {
  createIcons({
    icons: { ArrowLeft, ArrowRight, ArrowUpRight, Bot, CircleHelp, Download, Equal, Grid3x3, Link2, Radio, RefreshCw, RotateCcw, Settings, Share2, Trophy, UsersRound },
    attrs: { 'aria-hidden': 'true' },
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-dialog]')) {
    button.addEventListener('click', () => element<HTMLDialogElement>(button.dataset.dialog + '-dialog').showModal());
  }
  return { gameURL: setupSharing(), defaultVanish: setupSettings(audio) };
}

let noticeTimer: number | undefined;
export function notify(message: string) {
  element('notice').textContent = message;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { element('notice').textContent = ''; }, 4000);
}

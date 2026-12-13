import { inviteValue, setInviteCode } from '@chrisawad/multiplayer';
import type { Mode } from '../game';
import { element } from './dom';

type Screen = 'home' | 'setup' | 'room' | 'game';
type NavigationActions = {
  openSetup(mode: Mode): void;
  openSetupFromURL(mode: Mode, url: URL): void;
  clearGame(): void;
  online(): boolean;
};

function recordMode(next: Mode) {
  if (history.state?.tttMode !== next) {
    const destination = new URL(location.href);
    // A new mode or a direct invite has one Back destination throughout setup and play.
    if (!history.state?.tttMode || history.state.tttMode === 'home') {
      const modesURL = new URL(destination);
      setInviteCode(modesURL, null);
      history.replaceState({ ...history.state, tttMode: 'home' }, '', modesURL);
      history.pushState({ ...history.state, tttMode: next }, '', destination);
    } else {
      history.replaceState({ ...history.state, tttMode: next }, '');
    }
  }
}

function clearInviteURL() {
  const url = new URL(location.href);
  if (inviteValue(url) === null) return;
  setInviteCode(url, null);
  history.replaceState(history.state, '', url);
}

export function createNavigation(actions: NavigationActions) {
  const leaveDialog = element<HTMLDialogElement>('leave-dialog');
  let screen: Screen = 'home';
  let leaveToModes = false;
  let dismissAfterBack: HTMLDialogElement | undefined;

  function showScreen(name: Screen) {
    if (screen === name) return;
    element(screen).hidden = true;
    screen = name;
    element(screen).hidden = false;
    element(screen + '-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function reset() {
    actions.clearGame();
    clearInviteURL();
    if (leaveDialog.open) leaveDialog.close('stay');
  }

  function goHome() {
    reset();
    showScreen('home');
  }

  function exitOnline() {
    reset();
    actions.openSetup('online');
  }

  function requestHome() {
    if (screen === 'home') return;
    if (actions.online() && screen === 'game') leaveDialog.showModal();
    else history.back();
  }

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
    button.addEventListener('click', () => actions.openSetup(button.dataset.mode as Mode));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-home], #home-button')) {
    button.addEventListener('click', requestHome);
  }
  element('room-back').addEventListener('click', exitOnline);
  leaveDialog.addEventListener('close', () => {
    const action = leaveDialog.returnValue;
    leaveDialog.returnValue = '';
    if (action === 'leave') {
      exitOnline();
      if (leaveToModes) history.back();
    }
    leaveToModes = false;
  });
  window.addEventListener('popstate', event => {
    const route = event.state?.tttMode;
    if (route === 'home' && screen !== 'home') {
      const modal = document.activeElement?.closest('dialog[open]') ?? document.querySelector('dialog[open]');
      if (modal instanceof HTMLDialogElement) {
        dismissAfterBack = modal;
        history.forward();
      } else if (actions.online() && screen === 'game') {
        // Restore the room entry before asking, so Keep playing leaves Back usable.
        leaveToModes = true;
        history.forward();
      } else goHome();
    } else if (route === 'ai' || route === 'local' || route === 'online') {
      if (dismissAfterBack) {
        dismissAfterBack.close();
        dismissAfterBack = undefined;
      } else if (screen === 'home') actions.openSetupFromURL(route, new URL(location.href));
      else if (leaveToModes && screen === 'game' && !leaveDialog.open) leaveDialog.showModal();
      else leaveToModes = false;
    }
  });
  window.addEventListener('hashchange', event => {
    if (history.state?.tttMode) return; // The preceding popstate already handled this traversal.
    const requested = inviteValue(new URL(event.newURL));
    if (requested !== null && requested !== inviteValue(new URL(event.oldURL))) location.reload();
  });

  return { showScreen, recordMode, requestHome, goHome, exitOnline, get screen() { return screen; } };
}

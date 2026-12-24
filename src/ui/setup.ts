import { isRoomCode } from '@chrisawad/multiplayer';
import {
  defaultPlayers, palette, player, type Color, type Difficulty, type Mark, type Mode, type Player,
} from '../game';
import { loadDifficulty, loadProfiles, saveDifficulty, saveProfiles } from '../saves';
import { element, markIcon, modeTitles } from './dom';

type RoomRole = 'host' | 'guest' | 'public';
type SetupActions = {
  start(mode: 'ai' | 'local', players: [Player, Player], level: Difficulty, vanish: boolean): void;
  openRoom(action: 'join' | 'public' | 'create', profile: Player, code: string, vanish: boolean): void;
  resume(mode: Mode): void;
};

const descriptions = {
  ai: 'Choose your color and how tough T-3PO should play.',
  local: 'Take turns on this screen.',
  online: '',
};
const difficultyHints = {
  easy: 'T-3PO plays at random.',
  medium: 'T-3PO spots immediate wins and blocks.',
  hard: 'T-3PO looks ahead and plays a perfect game.',
};

function profileFields(slot: 'one' | 'two', label: string, mark: Mark, profile: Player) {
  const container = element('profile-' + slot);
  const template = element<HTMLTemplateElement>('profile-template');
  const fields = document.importNode(template.content, true);
  const icon = fields.querySelector<HTMLElement>('.profile-icon')!;
  const selected = fields.querySelector<HTMLElement>('.selected-color')!;
  function showColor(color: Color) {
    icon.style.color = selected.style.color = palette[color];
    selected.textContent = color;
  }
  showColor(profile.color);
  icon.replaceChildren(markIcon(mark));
  fields.querySelector('.profile-heading strong')!.textContent = label;
  fields.querySelector('small')!.textContent = 'Starts as ' + mark;
  const name = fields.querySelector('input')!;
  name.id = name.name = 'name-' + slot;
  name.value = profile.name;
  fields.querySelector('label')!.htmlFor = name.id;
  const swatches = fields.querySelector('.swatches')!;
  for (const [color, hex] of Object.entries(palette)) {
    const swatch = document.createElement('label');
    swatch.className = 'swatch';
    swatch.style.setProperty('--swatch', hex);
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'color-' + slot;
    radio.value = color;
    radio.checked = color === profile.color;
    radio.setAttribute('aria-label', color);
    radio.addEventListener('change', () => showColor(color as Color));
    swatch.append(radio, document.createElement('span'));
    swatches.append(swatch);
  }
  container.replaceChildren(fields);
}

function profileFrom(formData: FormData, slot: 'one' | 'two', fallback: Player) {
  return player(String(formData.get('name-' + slot) ?? ''), (formData.get('color-' + slot) as Color) || fallback.color, fallback.name);
}

export function createSetup(actions: SetupActions) {
  const form = element<HTMLFormElement>('setup-form');
  const variant = element<HTMLSelectElement>('game-variant');
  const joinCode = element<HTMLInputElement>('join-code');
  const joinError = element('join-error');
  const resume = element<HTMLButtonElement>('resume-button');
  let mode: Mode = 'local';
  let difficulty: Difficulty = 'medium';

  function clearRoomError() {
    joinError.textContent = '';
    joinCode.removeAttribute('aria-invalid');
    joinCode.removeAttribute('aria-describedby');
  }

  function showRoomError(message: string) {
    joinError.textContent = message;
    joinError.focus();
  }

  function setRoomRole(role: RoomRole) {
    const joining = role === 'guest';
    form.querySelector<HTMLInputElement>(`[name="room-role"][value="${role}"]`)!.checked = true;
    element('code-field').hidden = !joining;
    joinCode.disabled = !joining;
    element('variant-choice').hidden = joining;
    variant.disabled = joining;
    clearRoomError();
    element('room-hint').textContent = joining
      ? 'Use the five-character code from your friend.'
      : role === 'public' ? 'Find an opponent playing the same rules.'
      : 'Invite a friend with a code, link, or QR code.';
    element('start-label').textContent = { guest: 'Join room', public: 'Find public game', host: 'Create private room' }[role];
    const icon = element('profile-one').querySelector<HTMLElement>('.profile-icon')!;
    icon.replaceChildren(markIcon(joining ? 'O' : 'X'));
    element('profile-one').querySelector('small')!.textContent = role === 'public' ? 'Choose your look' : joining ? 'Starts as O' : 'Starts as X';
  }

  function setDifficulty(value: Difficulty) {
    difficulty = value;
    form.querySelector<HTMLInputElement>(`[name="difficulty"][value="${difficulty}"]`)!.checked = true;
    element('difficulty-hint').textContent = difficulty === 'hard' && variant.value === 'vanish'
      ? 'T-3PO looks eight moves ahead, including marks that vanish.' : difficultyHints[difficulty];
  }

  function configure(next: Mode, defaultVanish: boolean, canResume: boolean, code?: string) {
    mode = next;
    const [first, second] = loadProfiles(mode, code !== undefined);
    profileFields('one', mode === 'local' ? 'Player 1' : 'Your player', 'X', first);
    profileFields('two', 'Player 2', 'O', second);
    variant.value = defaultVanish ? 'vanish' : 'standard';
    variant.disabled = false;
    element('variant-choice').hidden = false;
    setDifficulty(loadDifficulty());
    element('setup').classList.toggle('local-setup', mode === 'local');
    element('setup-title').textContent = modeTitles[mode];
    element('setup-description').textContent = descriptions[mode];
    element('profile-two').hidden = mode !== 'local';
    element('ai-options').hidden = mode !== 'ai';
    element('room-choice').hidden = mode !== 'online';
    form.classList.toggle('online-form', mode === 'online');
    element('setup-description').hidden = mode === 'online';
    joinCode.value = code ?? '';
    clearRoomError();
    if (mode === 'online') setRoomRole(code === undefined ? 'host' : 'guest');
    else element('start-label').textContent = 'Start battle';
    resume.hidden = !canResume;
    resume.textContent = mode === 'online' ? 'Resume room' : 'Resume match';
  }

  function enteredCode() {
    const code = joinCode.value.trim().toUpperCase();
    return mode === 'online' && !joinCode.disabled && isRoomCode(code) ? code : undefined;
  }

  resume.addEventListener('click', () => actions.resume(mode));
  form.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (input.name === 'difficulty') setDifficulty(input.value as Difficulty);
    if (event.target === variant && mode === 'ai') setDifficulty(difficulty);
    if (input.name === 'room-role') setRoomRole(input.value as RoomRole);
  });
  joinCode.addEventListener('input', clearRoomError);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const input = new FormData(form);
    const first = profileFrom(input, 'one', defaultPlayers[0]);
    const second = profileFrom(input, 'two', defaultPlayers[1]);
    saveProfiles(mode, [first, second]);
    const vanish = variant.value === 'vanish';
    if (mode !== 'online') {
      if (mode === 'ai') saveDifficulty(difficulty);
      actions.start(mode, [first, mode === 'ai' ? { name: 'T-3PO', color: 'coral' } : second], difficulty, vanish);
      return;
    }
    const role = input.get('room-role');
    if (role !== 'guest') {
      actions.openRoom(role === 'public' ? 'public' : 'create', first, '', vanish);
      return;
    }
    const code = enteredCode();
    if (!code) {
      joinError.textContent = 'Enter the five-character code from your friend.';
      joinCode.setAttribute('aria-invalid', 'true');
      joinCode.setAttribute('aria-describedby', joinError.id);
      joinCode.focus();
      return;
    }
    actions.openRoom('join', first, code, false);
  });

  return { configure, enteredCode, showRoomError, get mode() { return mode; } };
}

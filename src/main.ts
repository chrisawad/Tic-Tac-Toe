import '@fontsource-variable/outfit/wght.css';
import '@fontsource-variable/bricolage-grotesque/wght.css';
import { gameAudio } from './celebration';
import { createMatch, move, moveCount, type Match, type Mode, type Player, type PlayerIndex } from './game';
import { setupInstall } from './install';
import { createMultiplayer, createInviteControls, inviteURL, inviteValue, NoHostReply, readInviteCode, setInviteCode } from '@chrisawad/multiplayer';
import { applyRoomMove, enter, feedback, readyForRematch, roomStore, savedRoom, ticTacToeOnline,
  type OnlineView, type RoundAction, type Session } from './online';
import { createPlay, type OnlineOptions } from './play';
import { savedMode } from './saves';
import { element } from './ui/dom';
import { createNavigation } from './ui/navigation';
import { createSetup } from './ui/setup';
import { notify, setupToolbar } from './ui/toolbar';
import './style.css';

const audio = gameAudio();
const toolbar = setupToolbar(audio);
const setup = createSetup({
  start(mode, players, difficulty, vanish) {
    audio.unlock();
    navigation.showScreen('game');
    play.start(createMatch(players, vanish), { mode, difficulty });
  },
  openRoom(action, profile, code, vanish) {
    audio.unlock();
    void openOnline(action, profile, code, vanish);
  },
  resume(mode) {
    if (mode === 'online') {
      const saved = savedRoom();
      if (saved) void openOnline('restore', saved.room.players.player1, saved.room.code);
      return;
    }
    const saved = savedMode(mode);
    if (!saved) return;
    audio.unlock();
    navigation.showScreen('game');
    play.start(saved.match, { mode, difficulty: saved.difficulty });
  },
});
const navigation = createNavigation({ openSetup, openSetupFromURL, clearGame, online: () => setup.mode === 'online' });
const play = createPlay(audio, {
  menu: navigation.requestHome, moveOnline, rematchOnline, retryConnection: () => session?.retryConnection(),
});

function openSetup(mode: Mode, code?: string) {
  navigation.recordMode(mode);
  const canResume = mode === 'online' ? Boolean(savedRoom()) : Boolean(savedMode(mode));
  setup.configure(mode, toolbar.defaultVanish(), canResume, code);
  navigation.showScreen('setup');
}

function openSetupFromURL(next: Mode, url: URL) {
  const code = readInviteCode(url);
  const value = inviteValue(url);
  openSetup(next, code ?? value ?? undefined);
  if (next === 'online' && value !== null && !code) setup.showRoomError(feedback.roomMessages.invalidCode);
}

const connectionRoute = element('connection-route');
let roomPlayer: PlayerIndex = 0;
let ready: [boolean, boolean] = [false, false];
let session: Session | undefined;
let opening: AbortController | undefined;
let onlineView: OnlineView | undefined;
type Operation = Parameters<typeof enter>[0];
const invitations = createInviteControls({
  code: element('room-code'), link: element('invite-link'), qr: element('room-qr'),
  copy: element('copy-room'), share: element('share-room'),
}, { title: 'Play Tic Tac Toe', text: 'Join my Tic Tac Toe room.' }, () => notify('Invite link copied.'),
  code => inviteURL(code, toolbar.gameURL, 'fragment'));

function clearGame() {
  opening?.abort();
  opening = undefined;
  const current = session;
  session = undefined;
  void current?.leave();
  multiplayer.leave();
  invitations.clear();
  play.stop();
  onlineView = undefined;
}

function moveOnline(index: number) {
  if (session) { session.move(index); return; }
  const match = play.match;
  if (!match) return;
  const next = move(match, index, roomPlayer);
  if (next && multiplayer.send({ kind: 'move', round: match.round, ply: moveCount(match), cell: index })) {
    play.sync(next, legacyOptions());
  }
}

function rematchOnline() {
  if (session) { session.rematch(); return; }
  if (!play.match || ready[roomPlayer]) return;
  const message = { kind: 'ready' as const, round: play.match.round };
  if (multiplayer.send(message)) receive(message, roomPlayer);
}

// Original private invites still deliver individual actions instead of a room snapshot.
function legacyOptions(): OnlineOptions {
  return { mode: 'online', seat: roomPlayer, waiting: ready[roomPlayer] };
}

function receive(action: RoundAction, actor: PlayerIndex) {
  const match = play.match;
  if (!match) return;
  const next = action.kind === 'move' ? applyRoomMove(match, actor, action) : readyForRematch(match, ready, actor, action.round);
  if (!next) return;
  if (next.round !== match.round) ready = [false, false];
  play.sync(next, legacyOptions());
}

const multiplayer = createMultiplayer(ticTacToeOnline, {
  opening(code, restoring) {
    if (setup.mode !== 'online') openSetup('online', code ?? undefined);
    if (!restoring) {
      invitations.clear();
      element('invite').hidden = true;
      element('room-status').textContent = code ? `Joining room ${code}…` : 'Creating your room…';
    }
    navigation.showScreen('room');
  },
  invite(code, message) {
    element('room-status').textContent = message;
    element('invite').hidden = false;
    void invitations.show(code);
  },
  status(message) { element('room-status').textContent = message; },
  route(route) { connectionRoute.textContent = { direct: 'Direct', relay: 'Via relay', unknown: 'Route unknown' }[route]; },
  start(players, seat, selected) {
    invitations.clear();
    roomPlayer = seat;
    ready = [false, false];
    navigation.showScreen('game');
    play.start(createMatch(players), legacyOptions());
    if (seat === 1 && players[1].color !== selected.color) {
      notify(`You’re playing ${players[1].color}. Your host picked ${selected.color} too.`);
    }
  },
  action: receive,
  error(message, code) {
    navigation.goHome();
    openSetup('online', code ?? undefined);
    setup.showRoomError(message);
  },
});

function showOnline(view: OnlineView, selected: Player) {
  const { room, seat } = view;
  const previous = onlineView;
  onlineView = view;
  if (!previous) {
    const url = new URL(location.href);
    if (inviteValue(url) !== null && readInviteCode(url) !== room.code) {
      setInviteCode(url, room.code);
      history.replaceState(history.state, '', url);
    }
  }
  if (room.status === 'abandoned') {
    navigation.exitOnline();
    setup.showRoomError(view.notice || 'Your opponent left the room. Create a room or find a public game to play again.');
    return;
  }
  if (room.status === 'waiting' || !room.players.player2) {
    const waiting = room.public ? 'Looking for another player…' : 'Waiting for a friend to join…';
    element('room-status').textContent = view.notice || (room.state.vanished === undefined ? waiting : `Vanish · ${waiting}`);
    element('invite').hidden = false;
    if (element('room-code').textContent !== room.code) void invitations.show(room.code);
    return;
  }
  roomPlayer = seat === 'Player1' ? 0 : 1;
  const next: Match = { ...room.state, players: [room.players.player1, room.players.player2] };
  const options: OnlineOptions = {
    mode: 'online', seat: roomPlayer, waiting: room.rematchVotes?.[roomPlayer] ?? false, connection: view,
  };
  if (!play.match || navigation.screen !== 'game') {
    invitations.clear();
    navigation.showScreen('game');
    play.start(next, options);
    if (view.connected && roomPlayer === 1 && next.players[1].color !== selected.color)
      notify(`You’re playing ${next.players[1].color}. Your host picked ${selected.color} too.`);
  } else play.sync(next, options);
  connectionRoute.textContent = view.connected
    ? { direct: 'Direct', relay: 'Via relay', unknown: 'Route unknown' }[view.route] : view.retryAvailable ? 'Paused' : 'Reconnecting…';
}

async function openOnline(action: Operation, profile: Player, code = '', vanish = false) {
  opening?.abort();
  const attempt = new AbortController();
  opening = attempt;
  const status = element('room-status');
  invitations.clear();
  element('invite').hidden = true;
  status.textContent = { create: 'Creating your room…', join: `Joining room ${code}…`,
    public: 'Looking for another player…', restore: 'Reopening your room…' }[action];
  navigation.showScreen('room');
  try {
    const room = await enter(action, profile, vanish ? 'vanish' : '3x3', code, message => {
      if (!attempt.signal.aborted) status.textContent = message;
    }, attempt.signal);
    if (attempt.signal.aborted) { room.stop(); return; }
    session = room;
    room.watch(view => { if (session === room) showOnline(view, profile); });
  } catch (error) {
    if (attempt.signal.aborted) return;
    if (action === 'join' && (error instanceof NoHostReply || (error as { type?: string })?.type === 'peer-unavailable')) {
      // Invites issued before recoverable matches use the same five characters on the original endpoint.
      // The primary lookup already allowed time for a suspended host to return.
      multiplayer.join(profile, code, 0);
      return;
    }
    navigation.showScreen('setup');
    setup.showRoomError(feedback.roomFailure(error, action));
  } finally {
    if (opening === attempt) opening = undefined;
  }
}

const url = new URL(location.href);
const invited = readInviteCode(url);
const hasInvite = inviteValue(url) !== null;
const saved = !hasInvite || invited ? savedRoom(invited ?? undefined) : undefined;
const waiting = roomStore.waitingHost.read();
const restoreCode = saved?.room.code ?? (waiting && (!hasInvite || waiting.code === invited) ? waiting.code : '');
if (hasInvite || restoreCode) openSetupFromURL('online', url);
if (restoreCode) void openOnline('restore', saved?.room.players.player1 ?? waiting!.profile.player, restoreCode);
if (!restoreCode && (!hasInvite || invited)) multiplayer.restore(invited ?? undefined);
// An ordinary reload outside a room starts at Modes, with saved games offered in setup.
if (navigation.screen === 'home' && history.state?.tttMode && history.state.tttMode !== 'home') history.back();
setupInstall(
  element('install-button'), element('install-dialog'), element('update-button'), () => {
    const code = setup.enteredCode();
    if (!code || (navigation.screen !== 'setup' && navigation.screen !== 'room')) return;
    const target = new URL(location.href);
    setInviteCode(target, code);
    history.replaceState(history.state, '', target);
  },
);

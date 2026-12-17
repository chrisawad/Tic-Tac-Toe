import { EventEmitter } from 'node:events';
import type { DataConnection } from 'peerjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createGroupMultiplayer, type GroupRequest, type GroupResponse, type GroupRules, type GroupSave } from '../src/multiplayer';
import { hostFor, pack, roomAddress, unpack } from '../src/multiplayer/group-state';
import { startRoom, type Transfer } from '../src/multiplayer/group-room';

// A small independent counter game exercises the package without importing
// a drawing game or either of the two-player adapters.
type Counter = {
  player: { id: string };
  settings: { goal: number };
  state: { players: string[]; waiting: string[]; count: number; goal: number; secret: string };
  view: { count: number; hint?: string };
  action: 'increment' | 'hint';
  event: { type: 'hint'; text: string };
  stream: { type: 'cursor'; x: number };
};
type Out = GroupResponse<Counter> | Transfer<Counter>;
type In = GroupRequest<Counter>;
type State = Counter['state'];

class Channel extends EventEmitter {
  messages: Out[] = [];
  open = true;
  send(raw: string) { this.messages.push(JSON.parse(raw)); }
  write(data: In) { this.emit('data', JSON.stringify(data)); }
  close() { if (this.open) { this.open = false; this.emit('close'); } }
  last<T extends Out['type']>(type: T) {
    return this.messages.filter((message): message is Extract<Out, { type: T }> => message.type === type).at(-1);
  }
}

function game(isPublic = false) {
  const saves = new Map<string, GroupSave<Counter>>();
  const empty = (): State => ({ players: [], waiting: [], count: 0, goal: 3, secret: 'host-only' });
  const rules: GroupRules<Counter> = {
    namespace: 'counter', maxPlayers: 8, maxViewers: 1,
    save: (key, value) => value ? saves.set(key, structuredClone(value)) : saves.delete(key),
    load: key => saves.get(key),
    validatePlayer: value => value.id ? '' : 'Missing ID',
    validateSettings: value => value.goal > 0 ? '' : 'Invalid goal',
    queueKey: value => String(value.goal),
    empty,
    restore: ({ players, waiting, count, goal, secret }) => ({ players, waiting, count, goal, secret }),
    players: state => ({ active: state.players.length, queued: state.waiting.length }),
    start: (host, first) => ({ ...empty(), players: [host.id, first.id], goal: host.goal }),
    enqueue: (state, guest) => { state.waiting.push(guest.id); },
    remove: (state, index) => {
      if (index >= state.players.length) state.waiting.splice(index - state.players.length, 1);
      else state.players.splice(index, 1);
    },
    promote: ({ players }, index) => { [players[0], players[index]] = [players[index], players[0]]; },
    finished: state => state.count >= state.goal,
    restart: (state, settings) => ({
      ...empty(), players: [...state.players, ...state.waiting], goal: settings?.goal ?? state.goal,
    }),
    act: (state, _seat, action) => {
      if (action === 'hint') return { type: 'hint', text: 'try again' };
      if (action !== 'increment') return false;
      state.count++;
      return true;
    },
    project: (state, viewer) => ({ count: state.count, hint: viewer === 1 ? 'personal' : undefined }),
    validView: view => Number.isInteger(view.count),
    validEvent: (value): value is Counter['event'] => (value as Counter['event'])?.type === 'hint',
    isStream: (value): value is Counter['stream'] => (value as Counter['stream'])?.type === 'cursor',
    stream: (_state, seat, data) => seat === 1 && Number.isFinite(data.x),
  };
  const host = hostFor(rules, { type: 'create', public: isPublic, id: 'owner', goal: 3 })!;
  const key = roomAddress(rules, host.code);
  const received: GroupResponse<Counter>[] = [];
  const room = startRoom(rules, host, message => received.push(message), () => {});
  room.start();
  function connect(data: In) {
    const channel = new Channel();
    room.accept(channel as unknown as DataConnection);
    channel.write(data);
    return channel;
  }
  const join = (id: string) => connect({ type: 'join', code: host.code, id });
  const watch = () => connect({ type: 'watch', code: host.code });
  return { rules, host, key, saves, received, room, connect, join, watch };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout }));
  vi.stubGlobal('document', new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps a private screen outside eight seats and rejects untrusted role or replay changes', () => {
  const { rules, host, join, watch, room } = game();
  expect(typeof createGroupMultiplayer(rules)).toBe('function');
  const tv = watch();
  expect(tv.last('state')?.invite).toBe(host.code);
  const [first, queued] = Array.from({ length: 7 }, (_, i) => join('p' + (i + 1)));
  expect(tv.last('state')?.invite).toBeUndefined();
  expect(join('ninth').last('error')?.fatal).toBe(true);
  expect(watch().last('error')?.fatal).toBe(true);
  expect(tv.last('presence')).toMatchObject({ players: Array(8).fill(true), viewers: 1 });
  for (const observer of [queued, tv]) {
    observer.write({ type: 'action', action: 'increment' });
    observer.write({ type: 'replay', settings: { goal: 1 } });
    observer.write({ type: 'sync', probe: 23, seat: 1 } as In);
    expect(observer.last('state')).toMatchObject({ probe: 23, count: 0 });
    expect(observer.last('state')?.hint).toBeUndefined();
  }
  expect(first.last('state')?.hint).toBe('personal');
  expect(tv.last('welcome')?.token).toBe('');
  expect(JSON.stringify(tv.messages)).not.toMatch(/host-|guest-|personal/);
  first.write({ type: 'action', action: 'hint' });
  expect(first.last('hint')?.text).toBe('try again');
  expect(queued.last('hint')).toBeUndefined();
  expect(tv.last('hint')).toBeUndefined();
  room.play({ type: 'replay', settings: { goal: 1 } });
  expect(host.data.players).toHaveLength(2);
  room.play({ type: 'replay' });
  expect(host.data.players).toHaveLength(8);
  queued.write({ type: 'action', action: 'increment' });
  expect(tv.last('state')?.count).toBe(1);
  queued.write({ type: 'leave' });
  expect(host.data.count).toBe(1);
  expect(host.guests).toHaveLength(6);
  expect(tv.last('state')?.invite).toBe(host.code);
  room.close(true);
});

it('revokes the old seat, clears stale casting and broadcasts approved updates only once', () => {
  const { host, room, received, connect, watch, join } = game();
  const first = join('one');
  const tv = watch();
  const token = first.last('welcome')!.token;
  first.write({ type: 'castAudio', active: true });
  expect(tv.last('presence')?.castAudio).toBe(true);
  const fresh = connect({ type: 'resume', code: host.code, token });
  expect(first.last('error')?.fatal).toBe(true);
  expect(tv.last('presence')?.castAudio).toBe(false);
  first.write({ type: 'resume', code: host.code, token });
  first.write({ type: 'action', action: 'increment' });
  tv.write({ type: 'cursor', x: 1 });
  room.play({ type: 'cursor', x: 2 });
  fresh.write({ type: 'cursor', x: 3 });
  expect(host.data.count).toBe(0);
  expect(tv.messages.filter(message => message.type === 'cursor')).toEqual([{ type: 'cursor', x: 3 }]);
  expect(received.filter(message => message.type === 'cursor')).toHaveLength(1);
  expect(fresh.last('cursor')).toBeUndefined();
  expect(fresh.last('error')).toBeUndefined();
  room.close(true);
});

it('rotates the host key and promotes a connected active seat while preserving the disconnected seat', () => {
  const { rules, host, room, key, saves, watch, join } = game();
  const tv = watch();
  const first = join('one');
  const next = join('two');
  const other = join('three');
  room.play({ type: 'replay' });
  const token = first.last('welcome')!.token;
  first.close();
  room.play({ type: 'leave' });
  const saved = next.last('transfer')!.host;
  expect(saved.token).not.toBe(host.token);
  expect(saved.players).toEqual(['two', 'one', 'three']);
  expect(saved.guests).toEqual([token, other.last('welcome')!.token]);
  expect(saved.secret).toBe('host-only');
  expect(saves.has(key)).toBe(false);
  expect(other.last('transfer')).toBeUndefined();
  expect(tv.last('transfer')).toBeUndefined();
  expect(unpack(rules, saved, host.code, true)?.data.players).toEqual(saved.players);
  expect(unpack(rules, { ...saved, guests: [token, token] }, host.code, true)).toBeNull();
  expect(unpack(rules, { ...saved, guests: [] }, host.code, true)).toBeNull();
  next.emit('data', 'saved');
  return room.transferred;
});

it('restores a legacy single guest and isolates matching public rooms from TV and direct joins', () => {
  const { rules, host, room, key, saves, connect, watch, join } = game(true);
  const { code, token } = host;
  expect(join('one').last('error')?.fatal).toBe(true);
  expect(watch().last('error')?.fatal).toBe(true);
  const find = (goal: number) => connect({ type: 'joinPublic', id: 'one', code, goal });
  expect(find(4).last('error')?.fatal).toBe(true);
  const first = find(3);
  expect(first.last('welcome')?.public).toBe(true);
  expect(find(3).last('error')?.fatal).toBe(true);
  first.write({ type: 'castAudio', active: true });
  expect(first.last('presence')?.castAudio).toBe(false);
  const invited = connect({ type: 'join', code, id: 'two', invited: true });
  expect(invited.last('welcome')?.role).toBe(2);
  invited.write({ type: 'leave' });
  room.close(false);
  const { guests, ...saved } = saves.get(key)!;
  saves.set(key, { ...saved, guest: guests[0] } as unknown as GroupSave<Counter>);
  const restored = hostFor(rules, { type: 'resume', code, token })!;
  expect(pack(restored).guests).toEqual(guests);
  expect(() => hostFor(rules, { type: 'resume', code, token: token + 'X' })).toThrow(/closed/);
});

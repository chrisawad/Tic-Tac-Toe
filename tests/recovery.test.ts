import { afterEach, expect, it, vi } from "vitest";
import { Recovery } from "../src/multiplayer/recovery";
import { createRoomPersistence } from "../src/multiplayer/persistence";
import { roomValidator } from "../src/multiplayer/protocol";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("pauses recovery until an explicit retry and coalesces duplicate timers", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { setTimeout });
  const retry = vi.fn();
  const recovery = new Recovery();
  recovery.schedule(retry);
  recovery.pause("canceled");
  recovery.schedule(retry);
  vi.advanceTimersByTime(60_000);
  expect(retry).not.toHaveBeenCalled();
  recovery.reset();
  recovery.schedule(retry);
  recovery.schedule(retry);
  vi.advanceTimersByTime(2000);
  expect(retry).toHaveBeenCalledTimes(1);
});

function memory() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
    setItem: vi.fn((key: string, data: string) => { values.set(key, data); }),
  };
}

const store = createRoomPersistence({
  namespace: "test-recovery",
  isProfile: (p): p is { name: string } => !!p && typeof p === "object" && "name" in p && typeof p.name === "string",
  isSettings: (s): s is number => typeof s === "number",
});

it("prefers a newer tab save on quota failure without resurrecting a released seat", () => {
  vi.useFakeTimers();
  const local = memory();
  vi.stubGlobal("navigator", { locks: {} });
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", memory());
  const save = { room: { code: "ABC23", status: "active", moves: 0 }, seat: "Player1", ticket: "seat" };
  store.saveMatch(save);
  local.setItem.mockImplementationOnce(() => { throw new Error("full"); });
  const newer = { ...save, room: { ...save.room, moves: 1 } };
  store.saveMatch(newer);
  expect(store.readMatch()).toMatchObject({ room: { moves: 1 } });
  const original = sessionStorage;
  vi.stubGlobal("sessionStorage", memory());
  store.forgetMatch(save);
  vi.stubGlobal("sessionStorage", original);
  expect(store.readMatch()).toBeUndefined();
});

it("rejects inconsistent room states and incomplete players", () => {
  const valid = roomValidator({
    store, initial: () => 0, settings: () => 1, queueKey: String,
    isMove: (m): m is number => typeof m === "number",
    isState: (n): n is number => typeof n === "number",
    apply: state => state, revision: state => state, finished: state => state === 9,
  });
  const member = { name: "Chris", connected: true };
  const room = { code: "ABC23", status: "active", public: false, round: 1,
    players: { player1: member, player2: member }, state: 0 };
  expect(valid(room)).toBe(true);
  expect(valid({ ...room, public: 1 })).toBe(false);
  expect(valid({ ...room, status: "finished" })).toBe(false);
  expect(valid({ ...room, players: { player1: member } })).toBe(false);
  expect(valid({ ...room, rematchVotes: [1, true] })).toBe(false);
});

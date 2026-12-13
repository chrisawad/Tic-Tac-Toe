import type { AuthoritativeGame, MatchRoom } from "./authoritative";

export function sessionId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
}

/** Apply the same checks to a host snapshot and a browser save. */
export function roomValidator<P extends object, Settings, State, Move>(
  rules: AuthoritativeGame<P, Settings, State, Move>,
) {
  const { store } = rules;
  const member = (value: unknown) => store.isProfile(value) &&
    "connected" in value && typeof value.connected === "boolean";

  return function validRoom(value: unknown): value is MatchRoom<P, State> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const r = value as MatchRoom<P, State>;
    if (!store.codes.isRoomCode(r.code) || !Number.isSafeInteger(r.round) || r.round < 1 ||
        typeof r.public !== "boolean" || !member(r.players?.player1) || !rules.isState(r.state)) return false;
    if (r.rematchVotes !== undefined && (!Array.isArray(r.rematchVotes) || r.rematchVotes.length !== 2 ||
        !r.rematchVotes.every(vote => typeof vote === "boolean"))) return false;
    if (r.rematchRequester !== undefined && r.rematchRequester !== "Player1" &&
        r.rematchRequester !== "Player2") return false;
    if (r.status === "waiting") return r.players.player2 === undefined && !rules.finished(r.state);
    if (!member(r.players.player2)) return false;
    if (r.status === "abandoned") return true;
    return (r.status === "active" || r.status === "finished") &&
      (r.status === "finished") === rules.finished(r.state);
  };
}

import { EventEmitter } from 'node:events';
import type { Peer, DataConnection } from 'peerjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupRelay, type VerifyRelay } from '../src/multiplayer/relay-client';
import { digest, label } from '../src/multiplayer/relay-admission';
import { RelayCanceled } from '../src/multiplayer/feedback';

const game = 'counter-v1';
const hostPeer = game + '-ABCDE';
const guestPeer = game + '-' + 'B'.repeat(24);
const url = 'https://relay.example/';
const configuration = { iceServers: [{ urls: 'turn:example.com:3478', username: 'seat', credential: 'key' }] };
const control = (metadata: object, peer = guestPeer) => Object.assign(new EventEmitter(), {
  open: true, peer, label, metadata, close: vi.fn(),
}) as unknown as DataConnection;
function transport(id: string, send: (message: Record<string, string>) => void) {
  return Object.assign(new EventEmitter(), {
    open: true, id,
    connect(peer: string, options: { metadata: Record<string, string> }) {
      send(options.metadata);
      return control({}, peer);
    },
  }) as unknown as Peer;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('location', { href: 'https://counter.example/' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function requestFixture(verifyRelay: VerifyRelay, limited: string) {
  const life = new AbortController();
  const calls: string[] = [];
  const phases: string[] = [];
  const redemptions: Record<string, string>[] = [];
  let commitment = '';
  const peer = transport(guestPeer, message => {
    phases.push(message.phase);
    if (message.phase !== 'request') return;
    commitment = message.commitment;
    peer.emit('connection', control({ game, commitment, phase: 'offer', match: 'one' }, hostPeer));
  });
  const relay = groupRelay({ namespace: 'counter', relayUrl: url, verifyRelay });
  let limitedOnce = false;
  vi.stubGlobal('fetch', async (target: URL, init: RequestInit) => {
    const path = target.pathname.split('/').at(-1)!;
    calls.push(path);
    if (path === 'credentials') redemptions.push(JSON.parse(String(init.body)));
    if (limited === path && !limitedOnce) {
      limitedOnce = true;
      return Response.json({}, { status: 429 });
    }
    if (path === 'join') {
      peer.emit('connection', control({ game, commitment, phase: 'ready', match: 'one' }, hostPeer));
      return Response.json({ session: 'guest-session', sitekey: 'example' });
    }
    if (path === 'ticket') return Response.json({ ticket: 'ticket-' + calls.length });
    return Response.json(configuration);
  });
  const attempt = relay.requestMatchRelay(peer, hostPeer, { type: 'watch' }, life.signal);
  return { life, phases, redemptions, attempt, calls };
}

it.each(['join', 'ticket', 'credentials'])('respects a 429 on %s and uses fresh tickets and proofs', async limited => {
  let count = 0;
  const fixture = requestFixture(async () => 'proof-' + (++count), limited);
  await vi.waitFor(() => expect(fixture.calls).toContain(limited));
  // The last attempt was rate-limited. No retry is due before a full minute.
  const previous = [...fixture.calls];
  await vi.advanceTimersByTimeAsync(59_000);
  expect(fixture.calls).toEqual(previous);
  await vi.advanceTimersByTimeAsync(2100);
  const grant = await fixture.attempt;
  expect(grant.match).toBe('one');
  expect(grant.config.iceTransportPolicy).toBe('relay');
  expect(fixture.calls.filter(path => path === limited)).toHaveLength(2);
  expect(fixture.phases).toEqual(['request']);
  if (limited === 'credentials') {
    const [first, second] = fixture.redemptions;
    expect(first.turnstileToken).not.toBe(second.turnstileToken);
    expect(first.ticket).not.toBe(second.ticket);
  }
});

it('aborts a pending quota wait immediately on room shutdown', async () => {
  const fixture = requestFixture(async () => 'example-proof', 'credentials');
  await vi.waitFor(() => expect(fixture.calls).toContain('credentials'));
  fixture.life.abort();
  await expect(fixture.attempt).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fixture.calls).toEqual(['join', 'ticket', 'credentials']);
});

it('sends a cancellation signal without requesting credentials or retrying', async () => {
  const fixture = requestFixture(async () => { throw new RelayCanceled(); }, '');
  await expect(fixture.attempt).rejects.toBeInstanceOf(RelayCanceled);
  expect(fixture.calls).toEqual(['join']);
  expect(fixture.phases).toEqual(['request', 'cancel']);
});

it('ties a resume grant to its original peer, proof and seat, and spends it only once', async () => {
  const phases: string[] = [];
  const peer = transport(hostPeer, message => phases.push(message.phase));
  const life = new AbortController();
  const relay = groupRelay({ namespace: 'counter', relayUrl: url, verifyRelay: async () => 'example-proof' });
  const token = 'guest-' + 'Y'.repeat(32);
  const accept = vi.fn();
  const admit = relay.relayHost(peer, { guests: [token], permits: purpose => purpose === 'resume' }, life.signal);
  const commitment = await digest('private-code');
  const metadata = { phase: 'request', game, purpose: 'resume', commitment };
  const post = vi.fn(async (target: URL, init: RequestInit) => {
    expect(init.body).not.toContain(token);
    if (target.pathname.endsWith('/matches')) return Response.json({ match: 'one', session: 'host', sitekey: 'example' });
    if (target.pathname.endsWith('/ticket')) return Response.json({ ticket: 'ticket' });
    return Response.json(configuration);
  });
  vi.stubGlobal('fetch', post);
  admit(control({ ...metadata, proof: 'wrong' }), accept);
  await vi.waitFor(() => expect(phases).toEqual(['denied']));
  expect(post).not.toHaveBeenCalled();
  admit(control({ ...metadata, proof: await digest(commitment + ':' + token) }), accept);
  await vi.waitFor(() => expect(phases).toEqual(['denied', 'offer', 'ready']));
  const useGrant = (id: string, purpose: string) => {
    const channel = { label: 'game', peer: id, metadata: { app: game, type: purpose, relayMatch: 'one' },
      close: vi.fn(), peerConnection: { setConfiguration: vi.fn() } };
    admit(channel as unknown as DataConnection, accept);
    return channel;
  };
  expect(useGrant('unrelated-peer', 'resume').close).toHaveBeenCalledOnce();
  expect(useGrant(guestPeer, 'join').close).toHaveBeenCalledOnce();
  expect(accept).not.toHaveBeenCalled();
  expect(useGrant(guestPeer, 'resume').peerConnection.setConfiguration).toHaveBeenCalledWith(
    expect.objectContaining({ iceTransportPolicy: 'relay' }));
  expect(accept).toHaveBeenCalledWith({ purpose: 'resume', token });
  expect(useGrant(guestPeer, 'resume').close).toHaveBeenCalledOnce();
  expect(accept).toHaveBeenCalledOnce();
  life.abort();
});

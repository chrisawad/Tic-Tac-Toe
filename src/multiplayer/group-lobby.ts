import { Peer, type PeerOptions } from 'peerjs'
import type { GroupRules, GroupTypes } from './group-types'
import { validCode } from './group-state'
import { expireSignalingChannel, sendSignalingOffer } from './signaling'

export function createLobby<G extends GroupTypes>(rules: GroupRules<G>, peerOptions: PeerOptions) {
  // Only waiting hosts occupy slots. The player connection uses the room's
  // independent peer, so the slot can be released as soon as a guest joins.
  const slots = 8
  const offline = 'Couldn’t reach the game service. Check your internet connection.'
  const lookupLabel = rules.namespace + '-lookup-v1'
  const inviteLabel = rules.namespace + '-invite-v1'
  const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
  type Settings = G['settings']

  function lobbyId(settings: Settings) {
    // Only matching settings share slots. Keep names and device preferences out of discovery.
    const site = location.origin + location.pathname.replace(/\/(index\.html)?$/, '')
    let hash = 2166136261
    for (const char of [site, rules.queueKey(settings)].join('|'))
      hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
    return rules.namespace + '-lobby-v2-' + (hash >>> 0).toString(36) + '-'
  }

  function advertise(
    settings: Settings,
    code: string,
    ready: () => void,
    failed: (message: string) => void,
    race?: { contested: Set<string>; retry: () => void },
  ) {
    const prefix = lobbyId(settings)
    let peer: Peer | undefined
    let stopped = false
    const timer = window.setTimeout(() => fail(offline), 12_000)
    function stop() {
      stopped = true
      clearTimeout(timer)
      peer?.destroy()
    }
    function fail(message: string) {
      if (stopped) return
      stop()
      failed(message)
    }
    function claim(slot: number) {
      if (stopped) return
      if (slot === slots) return fail('These games are busy. Try another nickname or try again shortly.')
      try {
        const id = prefix + slot
        const candidate = new Peer(id, peerOptions)
        peer = candidate
        const active = () => !stopped && candidate === peer
        candidate.on('open', () => {
          if (!active()) return
          clearTimeout(timer)
          ready()
        })
        candidate.on('call', (call) => call.close())
        candidate.on('connection', (channel) => {
          if (!active() || channel.label === inviteLabel) return channel.close()
          expireSignalingChannel(channel)
          // The signaling service can route a connection to our ID before
          // acknowledging it. Do not expose the code until ready() has opened
          // the game itself, even when the data channel opens first.
          if (channel.label === lookupLabel) {
            const lookup = channel.metadata?.lookup
            if (typeof lookup !== 'string' || !uuid.test(lookup) ||
                !channel.peer.startsWith(prefix) || !uuid.test(channel.peer.slice(prefix.length))) return
            // Offer metadata travels over signaling. Only the actual game
            // needs to negotiate a relay if a direct route is blocked.
            const reply = () => {
              if (!active()) return
              sendSignalingOffer(candidate, channel.peer, inviteLabel, { lookup, code })
            }
            if (candidate.open) reply()
            else candidate.once('open', reply)
            return
          }
          // Older searchers only understand replies over the data channel.
          const offer = () => {
            if (active() && channel.open) channel.send(code)
          }
          channel.on('open', () => {
            if (candidate.open) offer()
            else candidate.once('open', offer)
          })
        })
        candidate.on('error', (error) => {
          if (!active()) return
          if (error.type === 'unavailable-id') {
            // Retry a contested slot once even when an earlier probe stalled.
            // Don't loop forever on an unreachable host or a rejected nickname.
            if (race && !race.contested.has(id)) {
              race.contested.add(id)
              stop()
              return race.retry()
            }
            peer = undefined
            candidate.destroy()
            claim(slot + 1)
          } else if (error.type !== 'webrtc' && error.type !== 'peer-unavailable') fail(offline)
        })
        candidate.on('disconnected', () => {
          if (active()) fail(offline)
        })
      } catch {
        fail(offline)
      }
    }
    queueMicrotask(() => claim(0))
    return stop
  }

  // Nicknames are exchanged only when joining the actual game. The waiting
  // channel carries just a code, which never grants player or spectator access.
  function findPublic(
    settings: Settings,
    found: (code: string) => void,
    empty: () => void,
    failed: (message: string) => void,
    excluded: readonly string[] = [],
  ) {
    const prefix = lobbyId(settings)
    let peer: Peer | undefined
    let stopped = false
    const timers: number[] = []
    const missed = new Set<string>()
    const lookups = new Map<string, string>()
    function stop() {
      stopped = true
      for (const timer of timers) clearTimeout(timer)
      peer?.destroy()
    }
    function fail(message: string) {
      if (stopped) return
      stop()
      failed(message)
    }
    function noMatch() {
      if (stopped) return
      stop()
      empty()
    }
    function skip(id: string) {
      missed.add(id)
      if (missed.size === slots) noMatch()
    }
    function accept(id: string, code: unknown) {
      if (stopped || !lookups.delete(id)) return
      if (!validCode(rules, code) || excluded.includes(code)) return skip(id)
      stop()
      found(code)
    }
    function probe(id: string) {
      if (!peer || stopped) return
      const lookup = crypto.randomUUID()
      lookups.set(id, lookup)
      const channel = peer.connect(id, { reliable: true, label: lookupLabel, metadata: { lookup } })
      // A failed data channel can still be followed by a signaling reply.
      channel.on('error', () => channel.close())
      channel.on('data', (code) => accept(id, code))
    }
    queueMicrotask(() => {
      if (stopped) return
      try {
        const timer = window.setTimeout(() => fail(offline), 9000)
        timers.push(timer)
        peer = new Peer(prefix + crypto.randomUUID(), peerOptions)
        peer.on('connection', (channel) => {
          const lookup = lookups.get(channel.peer)
          if (channel.label !== inviteLabel || !lookup || channel.metadata?.lookup !== lookup) return channel.close()
          expireSignalingChannel(channel)
          accept(channel.peer, channel.metadata.code)
        })
        peer.on('call', (call) => call.close())
        peer.on('disconnected', () => fail(offline))
        peer.on('error', (error) => {
          if (error.type === 'peer-unavailable') {
            // Multiple ICE candidates can each trigger an EXPIRE for one slot.
            const id = error.message.split(' ').at(-1)
            if (id?.startsWith(prefix)) skip(id)
          } else if (error.type !== 'webrtc') fail(offline)
        })
        peer.on('open', () => {
          clearTimeout(timer)
          // Usually slot zero answers before any other channel is needed.
          for (let i = 0; i < slots; i++) timers.push(window.setTimeout(() => probe(prefix + i), i * 125))
          timers.push(window.setTimeout(noMatch, 5500))
        })
      } catch {
        fail(offline)
      }
    })
    return stop
  }

  return { advertise, findPublic }
}

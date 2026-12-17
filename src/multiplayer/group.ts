import { Peer, type DataConnection, type PeerOptions } from 'peerjs'
import type { GroupJoin, GroupRequest, GroupRules, GroupTypes, Receive, RoomEvent, Viewer } from './group-types'
import { guestToken, hostFor, pack, randomId, roomAddress, unpack, validCode, validResponse } from './group-state'
import { createLobby } from './group-lobby'
import { sendTo, startRoom, type Transfer } from './group-room'
import { directRtcConfig, onDirectRouteStalled } from './rtc'
import { groupRelay, receiveOffer, relayMessage, verificationWindow } from './relay-client'

export type {
  GroupJoin, GroupRequest, GroupResponse, GroupRole, GroupRules, GroupSave, GroupTypes, Snapshot, Viewer,
} from './group-types'

/** Opt-in host-authoritative groups. No browser or signaling work until a room opens. */
export function createGroupMultiplayer<G extends GroupTypes>(rules: GroupRules<G>) {
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(rules.namespace)) throw new RangeError('Invalid game namespace.')
  if (!Number.isInteger(rules.maxPlayers) || rules.maxPlayers < 2 || rules.maxPlayers > 8) {
    throw new RangeError('Groups support two to eight players.')
  }
  const relayEnabled = !!rules.relayUrl
  const peerOptions: PeerOptions = {
    secure: true, debug: 0, ...rules.peerOptions,
    ...(relayEnabled && { config: directRtcConfig }),
  }
  const { advertise, findPublic } = createLobby(rules, peerOptions)
  const { relayHost, requestMatchRelay, connectGuest } = groupRelay(rules)

  /** PeerServer only introduces browsers. Player details and game events travel
   * over their ordered WebRTC data channel, after it opens. */
  return function openPeer(
    request: GroupJoin<G>, receive: Receive<G>, lost: (pause?: string) => void, onRelay?: () => void,
  ) {
    let viewer: Viewer = request.type === 'watch' ? 'tv' : 1
    let peer: Peer | undefined
    let room: ReturnType<typeof startRoom<G>> | undefined
    let link: DataConnection | undefined
    let closed = false
    let ready = false
    let receivedState = false
    let probe = 0
    let probeTimer: number | undefined
    let pendingUpdates: G['stream'][] = []
    let signalRetry: number | undefined
    let signalDeadline: number | undefined
    let attempts = 0
    let retry: number | undefined
    let cancelLobby: (() => void) | undefined
    const tried: string[] = []
    const contested = new Set<string>()
    let openingPublic = false
    let life: AbortController | undefined
    let usingRelay = false
    let tryRelay: (() => boolean) | undefined
    let timeout: number
    function deadline(ms: number) {
      clearTimeout(timeout)
      timeout = window.setTimeout(() => {
        // A late signaling answer may leave less than the normal six-second
        // grace period before a saved seat would otherwise start over.
        if (tryRelay?.()) return
        if (usingRelay && !ready) relayFailed()
        else if (ready || request.type === 'resume') disconnected()
        else fail('Couldn’t connect. Check your network and try again.')
      }, ms)
    }
    deadline(request.type === 'resume' ? 9000 : 20_000)

    function relayFailed(error?: unknown) {
      if (closed) return
      const message = relayMessage(error)
      close(true) // Give cancellation metadata time to reach the other screen.
      // Let the app decide whether to show initial help or pause a saved seat.
      lost(message)
    }

    function close(flush = false) {
      if (closed) return
      closed = true
      life?.abort()
      clearTimeout(timeout)
      clearTimeout(retry)
      clearTimeout(probeTimer)
      clearTimeout(signalRetry)
      clearTimeout(signalDeadline)
      cancelLobby?.()
      room?.close(false)
      const current = peer
      if (room?.transferred) void room.transferred.then(() => current?.destroy())
      else if (flush) window.setTimeout(() => current?.destroy(), 150)
      else current?.destroy()
    }
    function fail(message: string) {
      if (closed) return
      close()
      receive({ type: 'error', message, fatal: true })
    }
    function disconnected() {
      if (closed) return
      close()
      lost()
    }

    // Chrome may keep a data channel marked open across phone sleep. Ask
    // for a fresh snapshot over it before discarding a usable connection.
    function refresh() {
      if (closed || !ready) return false
      if (room) return true
      if (!link?.open || !receivedState) return false
      if (probeTimer !== undefined) return true
      probeTimer = window.setTimeout(disconnected, 2500)
      sendTo(link, { type: 'sync', probe: ++probe })
      return true
    }

    function search() {
      if (closed || request.type !== 'joinPublic') return
      const problem = rules.validatePlayer(request) || rules.validateSettings(request)
      if (problem) return fail(problem)
      openingPublic = false
      life?.abort()
      if (usingRelay) deadline(20_000)
      usingRelay = false
      tryRelay = undefined
      const old = peer
      peer = undefined
      link = undefined
      old?.destroy()
      cancelLobby = findPublic(
        request,
        (code) => {
          tried.push(code)
          dial()
        },
        () => {
          openingPublic = true
          dial()
        },
        fail,
        tried,
      )
    }

    function dial() {
      if (closed) return
      try {
        const host = hostFor<G>(rules, request.type === 'joinPublic' && openingPublic
          ? { ...request, type: 'create', public: true }
          : request)
        const code =
          host?.code ??
          (request.type === 'joinPublic'
            ? tried.at(-1)!
            : 'code' in request
              ? request.code.trim().toUpperCase()
              : '')
        if (!validCode(rules, code)) return fail((rules.codeLength ?? 5) === 5
          ? 'Enter a five-character room code.' : 'Check the room code and try again.')
        if (!('RTCPeerConnection' in window)) return fail('This browser can’t connect to another screen.')
        life?.abort()
        life = new AbortController()
        const { signal } = life
        const client = new Peer(host ? roomAddress(rules, code) : roomAddress(rules, randomId(24)), peerOptions)
        peer = client
        function current() {
          return !closed && peer === client
        }
        const admit = host && relayHost(client, {
          guests: host.guests,
          permits(purpose) {
            if (purpose === 'watch') return room?.canWatch() ?? false
            if (host.setup.type !== 'create') return false
            if (purpose === 'resume') return host.guests.length > 0
            if (purpose === 'joinPublic') return !!host.setup.public && !host.guests.length
            return purpose === 'join' && host.guests.length < rules.maxPlayers - 1
          },
        }, signal)
        client.on('connection', (incoming) => {
          if (!current()) return incoming.close()
          if (!admit) return receiveOffer(incoming)
          if (!room) return incoming.close()
          admit(incoming, (approved) => room?.accept(incoming, approved))
        })
        client.on('call', (call) => call.close())
        client.on('open', () => {
          if (!current()) return
          clearTimeout(signalDeadline)
          if (ready) return
          if (host) {
            const start = () => {
              if (!current()) return
              clearTimeout(timeout)
              ready = true
              room = startRoom<G>(rules, host, receive, () => cancelLobby?.())
              room.start()
            }
            if (host.setup.type === 'create' && host.setup.public && !host.guests.length) {
              cancelLobby = advertise(host.setup, code, start, (message) => {
                if (ready || request.type === 'resume') disconnected()
                else fail(message)
              }, openingPublic ? { contested, retry: search } : undefined)
            } else start()
            return
          }
          connect()
        })
        // The signaling service has to return an answer before we can
        // distinguish a blocked direct route from a missing room.
        function connect(approval?: Awaited<ReturnType<typeof requestMatchRelay>>) {
          const channel = connectGuest(client, roomAddress(rules, code), request, approval)
          link = channel
          const pc = channel.peerConnection
          let opened = false
          function fallback() {
            if (!current() || link !== channel || opened || !relayEnabled || usingRelay || !pc?.remoteDescription)
              return false
            usingRelay = true
            tryRelay = undefined
            link = undefined
            channel.close()
            onRelay?.()
            deadline(verificationWindow + 5000)
            void requestMatchRelay(client, roomAddress(rules, code), request, signal).then((grant) => {
              if (!current()) return
              deadline(20_000)
              connect(grant)
            }).catch((error) => {
              if (current()) relayFailed(error)
            })
            return true
          }
          if (relayEnabled && !approval && pc) {
            tryRelay = fallback
            onDirectRouteStalled(pc, signal, fallback)
          }
          channel.on('iceStateChanged', (state) => {
            if (current() && link === channel && ready && state === 'disconnected' && !document.hidden) refresh()
          })
          channel.on('open', () => {
            if (link !== channel) return
            tryRelay = undefined
            opened = true
            if (current() && ('code' in request || request.type === 'joinPublic'))
              sendTo(channel, { ...request, code })
          })
          channel.on('data', (raw) => {
            if (!current() || link !== channel) return
            try {
              if (typeof raw !== 'string' || raw.length > 2_000_000) return fail('Invalid room data.')
              const data = JSON.parse(raw) as RoomEvent<G> | Transfer<G>
              if (data.type === 'transfer') {
                const takeover = ready && viewer !== 'tv' && unpack(rules, data.host, code, true)
                if (!takeover || takeover.setup.type !== 'create') return fail('Invalid room handoff.')
                rules.save(roomAddress(rules, code), pack<G>(takeover))
                receive({
                  type: 'welcome',
                  code,
                  role: 0,
                  token: takeover.token,
                  public: takeover.setup.public,
                })
                channel.send('saved')
                // Allow the receipt to flush. The old owner will disconnect
                // everyone as soon as it arrives, releasing the original code.
                window.setTimeout(disconnected, 500)
                return
              }
              if (
                data.type === 'welcome' &&
                !ready &&
                data.code === code &&
                (request.type === 'watch'
                  ? data.role === 'tv' && data.token === ''
                  : typeof data.role === 'number' &&
                    data.role >= 1 &&
                    data.role < rules.maxPlayers &&
                    Number.isInteger(data.role) &&
                    guestToken(data.token) && (request.type !== 'resume' || request.token === data.token))
              ) {
                ready = true
                viewer = data.role as Viewer
              } else if (!validResponse<G>(rules, data, viewer) || (!ready && data.type !== 'error')) {
                return fail('Invalid room data.')
              }
              // Welcome alone doesn't restore a turn. Keep the connection
              // deadline until the first board, including when resuming.
              if (data.type === 'state') {
                if (data.probe !== undefined && (probeTimer === undefined || data.probe !== probe)) return
                clearTimeout(timeout)
                viewer = data.seat ?? viewer
                receivedState = true
                if (data.probe === probe) {
                  clearTimeout(probeTimer)
                  probeTimer = undefined
                  // This ordered channel sent these updates after the sync
                  // request. The host's snapshot predates them.
                  const updates = pendingUpdates
                  pendingUpdates = []
                  return receive(data, updates)
                }
              }
              if (data.type === 'error' && data.fatal) {
                if (!ready && request.type === 'joinPublic') return search()
                return fail(data.message)
              }
              receive(data)
            } catch {
              fail('Invalid room data.')
            }
          })
          function ended() {
            if (!current() || link !== channel || fallback()) return
            if (approval && !ready) return relayFailed()
            if (!ready && request.type === 'joinPublic') return search()
            disconnected()
          }
          channel.on('error', ended)
          channel.on('close', ended)
        }
        client.on('error', (err) => {
          if (!current()) return
          // Per-channel handlers own ICE failure, including temporary signaling offers.
          if (!host && err.type === 'webrtc' && (link || usingRelay)) return
          // A failed incoming negotiation must not end an existing match.
          if (ready && host && (err.type === 'webrtc' || err.type === 'peer-unavailable')) return
          // Signaling loss is followed by 'disconnected'. Established data
          // channels can keep working while the host restores its listing.
          if (ready && ['network', 'socket-error', 'socket-closed'].includes(err.type)) return
          if (ready || request.type === 'resume') return disconnected()
          if (err.type === 'peer-unavailable' || err.type === 'unavailable-id') {
            if (request.type === 'joinPublic') return search()
            if ((request.type !== 'join' || attempts < 1) && attempts++ < 6) {
              peer = undefined
              client.destroy()
              retry = window.setTimeout(dial, 1250)
              return
            }
            return fail('Room not found. Check the code and try again.')
          }
          fail('Couldn’t reach the game service. Check your internet connection.')
        })
        client.on('disconnected', () => {
          if (!current()) return
          if (!ready) return disconnected()
          if (!host) {
            if (!link?.open) return disconnected()
            if (!document.hidden) refresh()
            return
          }
          clearTimeout(signalRetry)
          clearTimeout(signalDeadline)
          signalRetry = window.setTimeout(() => {
            if (!current() || !client.disconnected) return
            signalDeadline = window.setTimeout(disconnected, 10_000)
            try {
              client.reconnect()
            } catch {
              disconnected()
            }
          }, 750)
        })
        client.on('close', () => {
          if (current()) disconnected()
        })
      } catch (error) {
        fail(error instanceof RangeError ? error.message : 'This browser can’t connect to another screen.')
      }
    }

    queueMicrotask(request.type === 'joinPublic' ? search : dial)
    return {
      refresh,
      save() {
        room?.save()
      },
      send(message: GroupRequest<G>) {
        if (closed) return
        if (room) room.play(message)
        else if (link?.open && ready) {
          if (probeTimer !== undefined && rules.isStream(message)) pendingUpdates.push(message)
          sendTo(link, message)
        }
        if (message.type === 'leave') close(true)
      },
      close() {
        close()
      },
    }
  }
}

import type { DataConnection } from 'peerjs'
import type {
  Control, GroupRequest, GroupResponse, GroupRules, GroupSave, GroupTypes, Host, Receive, Viewer,
} from './group-types'
import { pack, randomId, roomAddress, validCode } from './group-state'
import type { Approved } from './relay-client'

export type Transfer<G extends GroupTypes> = { type: 'transfer'; host: GroupSave<G> }

export function sendTo(connection: DataConnection, message: object) {
  // Binary transport supports chunking. Cap the JSON payload before parsing at the other end.
  if (connection.open) connection.send(JSON.stringify(message))
}

export function startRoom<G extends GroupTypes>(
  rules: GroupRules<G>, host: Host<G>, receive: Receive<G>, matched: () => void,
) {
  const key = roomAddress(rules, host.code)
  const clients = new Map<DataConnection, Viewer>()
  const revoked = new WeakSet<DataConnection>()
  const viewerCount = () => [...clients.values()].filter(role => role === 'tv').length
  const mirror = host.setup.type === 'mirror'
  const isPublic = host.setup.type === 'create' && !!host.setup.public
  const canWatch = () => !closed && !isPublic && viewerCount() < (rules.maxViewers ?? 8)
  // Only live connections count. A replacement seat or a restored host must
  // report its own Cast session before it can silence anyone else's phone.
  let hostCasting = false
  const casters = new WeakSet<DataConnection>()
  const castAudio = () => hostCasting || [...clients.keys()].some((client) => casters.has(client))
  let clock: number | undefined
  let saveTimer: number | undefined
  let transferred: Promise<void> | undefined
  let closed = false
  function save() {
    clearTimeout(saveTimer)
    saveTimer = undefined
    if (!closed) rules.save(key, pack<G>(host))
  }

  function presence(only?: DataConnection) {
    const players = Array<boolean>(Math.max(2, host.guests.length + 1)).fill(false)
    players[0] = true
    let viewers = 0
    for (const role of clients.values()) {
      if (role === 'tv') viewers++
      else players[role] = true
    }
    const data: GroupResponse<G> = { type: 'presence', players, viewers, castAudio: castAudio() }
    if (only) return sendTo(only, data)
    receive(data)
    for (const client of clients.keys()) sendTo(client, data)
  }
  // Only the authenticated role selects a projection. Never send the private
  // state, the host credential, or another player's resume token in a snapshot.
  function state(viewer: Viewer, probe?: number): GroupResponse<G> {
    return {
      ...rules.project(host.data, viewer),
      type: 'state',
      probe,
      castAudio: castAudio(),
      seat: viewer === 'tv' ? undefined : viewer,
      invite: mirror ? host.invite
        : viewer === 'tv' && !isPublic && host.guests.length + 1 < rules.maxPlayers ? host.code : undefined,
      now: Date.now(),
    }
  }
  const deadline = () => mirror ? undefined : rules.deadline?.(host.data)
  function sync() {
    clearTimeout(clock)
    const end = deadline()
    if (end !== undefined && rules.expire) {
      clock = window.setTimeout(expire, Math.max(1, end - Date.now()))
    }
    save()
    if (!mirror) receive(state(0))
    for (const [client, role] of clients) sendTo(client, state(role))
  }
  function expire() {
    const end = deadline()
    if (closed || end === undefined) return
    if (Date.now() >= end) rules.expire?.(host.data)
    sync()
  }
  function visibility() {
    if (document.hidden) save()
    else expire()
  }
  function close(end: boolean) {
    if (closed) return
    if (!end && !transferred) save()
    closed = true
    clearTimeout(clock)
    clearTimeout(saveTimer)
    window.removeEventListener('pagehide', save)
    window.removeEventListener('pageshow', expire)
    document.removeEventListener('visibilitychange', visibility)
    if (end) {
      rules.save(key, null)
      for (const client of clients.keys()) {
        sendTo(client, { type: 'error', message: 'The host closed this room.', fatal: true })
      }
    }
    clients.clear()
  }

  function depart(index: number) {
    rules.remove(host.data, index)
    if (index === 0) {
      // A queued player can become active when fewer than two players remain.
      const { active } = rules.players(host.data)
      const successor =
        [...clients].find(([client, role]) => client.open && role === 1) ??
        [...clients].find(([client, role]) => client.open && typeof role === 'number' && role <= active)
      if (!successor) return close(true)
      const next = (successor[1] as number) - 1
      if (next) {
        rules.promote(host.data, next)
        const first = host.guests[0]
        host.guests[0] = host.guests[next]
        host.guests[next] = first
      }
      host.guests.shift()
      transferred = new Promise<void>((done) => {
        const timer = window.setTimeout(done, 5000)
        successor[0].on('data', (message) => {
          if (message !== 'saved') return
          clearTimeout(timer)
          done()
        })
      })
      sendTo(successor[0], { type: 'transfer', host: { ...pack<G>(host), token: 'host-' + randomId(32) } })
      close(false)
      rules.save(key, null)
      return
    }
    host.guests.splice(index - 1, 1)
    for (const [client, role] of clients) {
      if (role === index) {
        revoked.add(client)
        clients.delete(client)
        client.close()
      } else if (typeof role === 'number' && role > index) clients.set(client, role - 1)
    }
    sync()
    presence()
  }

  function play(message: GroupRequest<G>, from?: DataConnection) {
    if (closed) return
    const index = from ? clients.get(from) : 0
    if (typeof index !== 'number') return
    if (rules.isStream(message)) {
      if (!mirror && index >= rules.players(host.data).active) return
      const end = deadline()
      if (end !== undefined && Date.now() >= end) return expire()
      if (!rules.stream(host.data, mirror ? 'mirror' : index, message)) return
      saveTimer ??= window.setTimeout(save, 500)
      if (from) receive(message)
      for (const client of clients.keys()) if (client !== from) sendTo(client, message)
      return
    }
    if (message.type === 'castAudio') {
      if (isPublic || typeof message.active !== 'boolean') return
      if (message.active === (from ? casters.has(from) : hostCasting)) return
      if (!from) hostCasting = message.active
      else if (message.active) casters.add(from)
      else casters.delete(from)
      return presence()
    }
    if (message.type === 'leave') {
      if (!mirror && host.guests.length >= 2) return depart(index)
      close(true)
      if (from) receive({ type: 'error', message: 'The other player left the game.', fatal: true })
      return
    }
    if (mirror && !from && message.type === 'publish') {
      if (message.invite !== undefined && !validCode(rules, message.invite)) return
      const view = rules.mirror?.(message, message.invite)
      if (!view) return
      host.data = view
      host.invite = message.invite
      return sync()
    }
    const { active, queued } = rules.players(host.data)
    if (mirror || index >= active) return
    const end = deadline()
    if (end !== undefined && Date.now() >= end) return expire()
    if (message.type === 'replay' && !from) {
      if (!rules.finished(host.data) && (!queued || message.settings !== undefined)) return
      if (message.settings !== undefined && (!message.settings || rules.validateSettings(message.settings))) return
      const next = rules.restart(host.data, message.settings)
      if (!next) return
      host.data = next
    } else if (message.type === 'action') {
      const result = rules.act(host.data, index, message.action)
      if (!result) return
      if (result !== true) {
        receive(result)
        for (const [client, role] of clients) {
          if (typeof role === 'number' && role < active) sendTo(client, result)
        }
        return
      }
    } else return
    sync()
  }

  function accept(client: DataConnection, approved?: Approved) {
    const drop = () => {
      revoked.add(client)
      if (clients.delete(client) && !closed) presence()
      client.close()
    }
    const timer = window.setTimeout(drop, 15_000)
    client.on('error', drop)
    client.on('close', () => {
      clearTimeout(timer)
      revoked.add(client)
      if (clients.delete(client) && !closed) presence()
    })
    client.on('data', (raw) => {
      if (closed || revoked.has(client) || typeof raw !== 'string' || raw.length > 65536) return drop()
      try {
        const data = JSON.parse(raw) as Control<G>
        if (clients.has(client)) {
          if (data.type === 'sync' && Number.isSafeInteger(data.probe)) {
            sendTo(client, state(clients.get(client)!, data.probe))
            return presence(client)
          }
          if (data.type === 'leave' && clients.get(client) === 'tv') return drop()
          return play(data, client)
        }
        if (!('code' in data) || data.code !== host.code) return drop()
        if (approved && (approved.purpose !== data.type ||
            (data.type === 'resume' && approved.token !== data.token))) return drop()
        let role: Viewer
        if (data.type === 'watch' && !isPublic) {
          if (!canWatch()) throw new RangeError('Too many screens are watching.')
          role = 'tv'
        } else if (
          (data.type === 'join' || data.type === 'joinPublic') &&
          (data.type === 'joinPublic' ? isPublic : !isPublic || data.invited === true) &&
          host.setup.type === 'create'
        ) {
          if (data.type === 'joinPublic' && (rules.validateSettings(data) ||
              rules.queueKey(data) !== rules.queueKey(host.setup))) throw new RangeError('Game settings do not match.')
          const error = rules.validatePlayer(data)
          if (error) throw new RangeError(error)
          if (host.guests.length >= rules.maxPlayers - 1) throw new RangeError('This room is full.')
          if (host.guests.length) {
            if (data.type === 'joinPublic') throw new RangeError('This game has already started.')
            rules.enqueue(host.data, data)
          } else host.data = rules.start(host.setup, data)
          role = host.guests.push('guest-' + randomId(32))
          matched()
        } else if (data.type === 'resume' && host.guests.includes(data.token)) {
          role = host.guests.indexOf(data.token) + 1
          for (const [prior, seat] of clients) {
            if (seat === role) {
              revoked.add(prior)
              clients.delete(prior)
              sendTo(prior, { type: 'error', message: 'Your seat was reopened.', fatal: true })
              window.setTimeout(() => prior.close(), 100)
            }
          }
        } else throw new RangeError('Your seat is unavailable.')
        clearTimeout(timer)
        clients.set(client, role)
        sendTo(client, {
          type: 'welcome',
          code: host.code,
          role,
          token: role === 'tv' ? '' : host.guests[role - 1],
          public: isPublic || undefined,
        })
        if (data.type === 'join' || data.type === 'joinPublic') sync()
        else sendTo(client, state(role))
        presence()
      } catch (error) {
        revoked.add(client)
        sendTo(client, {
          type: 'error',
          message: error instanceof RangeError ? error.message : 'Invalid room message.',
          fatal: true,
        })
        window.setTimeout(drop, 100)
      }
    })
  }

  window.addEventListener('pagehide', save)
  window.addEventListener('pageshow', expire)
  document.addEventListener('visibilitychange', visibility)
  const end = deadline()
  if (end !== undefined && Date.now() >= end) rules.expire?.(host.data)
  function start() {
    receive({
      type: 'welcome',
      role: mirror ? 'mirror' : 0,
      code: host.code,
      token: host.token,
      public: isPublic || undefined,
    })
    sync()
    presence()
  }
  return {
    start,
    canWatch,
    accept,
    play,
    save,
    close,
    get transferred() {
      return transferred
    },
  }
}

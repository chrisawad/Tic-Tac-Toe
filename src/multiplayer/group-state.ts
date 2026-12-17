import type { GroupJoin, GroupRules, GroupSave, GroupTypes, Host, RoomEvent, Viewer } from './group-types'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export function randomId(length: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), byte => alphabet[byte % 32]).join('')
}

export const guestToken = (value: unknown): value is string =>
  typeof value === 'string' && /^guest-[A-Z2-9]{32}$/.test(value)

export function roomAddress<G extends GroupTypes>(rules: GroupRules<G>, code: string) {
  return rules.namespace + '-v1-' + code
}

export function validCode<G extends GroupTypes>(rules: GroupRules<G>, value: unknown): value is string {
  return typeof value === 'string' && value.length === (rules.codeLength ?? 5) && /^[A-Z2-9]+$/.test(value)
}

export function pack<G extends GroupTypes>(host: Host<G>): GroupSave<G> {
  const { data, ...meta } = host
  return { ...data, ...meta }
}

// Validate local saves and handoffs before claiming a room. Build a fresh
// object so a snapshot cannot introduce extra credentials into app state.
export function unpack<G extends GroupTypes>(
  rules: GroupRules<G>, raw: unknown, code: string, transfer = false,
): Host<G> | null {
  if (!raw || typeof raw !== 'object' || !validCode(rules, code)) return null
  const saved = raw as GroupSave<G> & { guest?: string }
  const { setup, token, invite } = saved
  // Older single-guest saves predate the ordered array of guest tickets.
  const guests = saved.guests ?? (!transfer && saved.guest ? [saved.guest] : [])
  if (saved.code !== code || typeof token !== 'string' || !/^host-[A-Z2-9]{32}$/.test(token) ||
      !Array.isArray(guests) || guests.length >= rules.maxPlayers || !guests.every(guestToken) ||
      new Set(guests).size !== guests.length ||
      (invite !== undefined && !validCode(rules, invite))) return null
  if (setup?.type === 'create') {
    if (rules.validatePlayer(setup) || rules.validateSettings(setup) ||
        (setup.public !== undefined && typeof setup.public !== 'boolean')) return null
  } else if (setup?.type !== 'mirror' || !rules.mirror || transfer || guests.length) return null

  const data = rules.restore(saved)
  if (!data) return null
  if (setup.type === 'create') {
    const { active, queued } = rules.players(data)
    if (active + queued !== (guests.length ? guests.length + 1 : 0) ||
        (transfer && active < 2)) return null
  }
  return { setup, code, token, guests, data, invite }
}

export function hostFor<G extends GroupTypes>(rules: GroupRules<G>, request: GroupJoin<G>): Host<G> | null {
  if (request.type === 'create' || request.type === 'mirror') {
    if (request.type === 'create') {
      const error = rules.validatePlayer(request) || rules.validateSettings(request)
      if (error) throw new RangeError(error)
    } else if (!rules.mirror) throw new RangeError('This game cannot share a screen.')
    return {
      code: randomId(rules.codeLength ?? 5), token: 'host-' + randomId(32),
      guests: [], setup: request, data: rules.empty(),
    }
  }
  if (request.type !== 'resume' || !request.token.startsWith('host-')) return null
  const saved = unpack(rules, rules.load(roomAddress(rules, request.code)), request.code)
  if (saved && saved.token === request.token) return saved
  throw new RangeError('This room has closed. Create a new room to play again.')
}

export function validResponse<G extends GroupTypes>(
  rules: GroupRules<G>, data: RoomEvent<G>, viewer: Viewer,
): boolean {
  const seat = (i: number) => Number.isInteger(i) && i >= 0 && i < rules.maxPlayers
  if ((data?.type === 'state' || data?.type === 'presence') &&
      data.castAudio !== undefined && typeof data.castAudio !== 'boolean') return false
  switch (data?.type) {
    case 'state':
      if (!Number.isFinite(data.now) ||
          (data.invite !== undefined && !validCode(rules, data.invite)) ||
          (data.seat !== undefined && (!seat(data.seat) || viewer === 'tv' || data.seat === 0))) return false
      return rules.validView(data, data.seat ?? viewer)
    case 'presence':
      return Array.isArray(data.players) && data.players.length >= 2 &&
        data.players.length <= rules.maxPlayers && data.players.every(v => typeof v === 'boolean') &&
        Number.isInteger(data.viewers) && data.viewers >= 0
    case 'error':
      return typeof data.message === 'string' && data.message.length <= 200 && typeof data.fatal === 'boolean'
    default:
      return rules.isStream(data) || (viewer !== 'tv' && rules.validEvent(data))
  }
}

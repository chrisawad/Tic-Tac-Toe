import type { PeerOptions } from 'peerjs'
import type { VerifyRelay } from './relay-client'

/** Game-specific payloads. Keep credentials and private state out of View and Event. */
export interface GroupTypes {
  player: object
  settings: object
  state: object
  view: object
  action: unknown
  stream: { type: string }
  event: { type: string }
}

export type GroupRole = number | 'tv' | 'mirror'
export type Viewer = number | 'tv'
export type Create<G extends GroupTypes> = { type: 'create'; public?: boolean } & G['player'] & G['settings']
export type GroupJoin<G extends GroupTypes> =
  | Create<G>
  | ({ type: 'joinPublic'; code?: string } & G['player'] & G['settings'])
  | ({ type: 'join'; code: string; invited?: boolean } & G['player'])
  | { type: 'watch'; code: string }
  | { type: 'mirror' }
  | { type: 'resume'; code: string; token: string }

export type Control<G extends GroupTypes> =
  | GroupJoin<G>
  | { type: 'sync'; probe: number }
  | { type: 'action'; action: G['action'] }
  | { type: 'castAudio'; active: boolean }
  | ({ type: 'publish'; now?: number; invite?: string } & G['view'])
  | { type: 'replay'; settings?: G['settings'] }
  | { type: 'leave' }

export type GroupRequest<G extends GroupTypes> = Control<G> | G['stream']
export type Snapshot<G extends GroupTypes> = {
  type: 'state'
  now: number
  seat?: number
  invite?: string
  castAudio?: boolean
  probe?: number
} & G['view']
export type RoomEvent<G extends GroupTypes> =
  | { type: 'welcome'; code: string; role: GroupRole; token: string; public?: boolean }
  | Snapshot<G>
  | { type: 'presence'; players: boolean[]; viewers: number; castAudio?: boolean }
  | { type: 'error'; message: string; fatal: boolean }

export type GroupResponse<G extends GroupTypes> = RoomEvent<G> | G['stream'] | G['event']
export type Receive<G extends GroupTypes> = (message: GroupResponse<G>, pending?: G['stream'][]) => void

export type HostMeta<G extends GroupTypes> = {
  code: string
  token: string
  guests: string[]
  setup: Create<G> | { type: 'mirror' }
  invite?: string
}
// Keep the game fields at the top level for existing saves and host transfers.
export type GroupSave<G extends GroupTypes> = HostMeta<G> & G['state']
export type Host<G extends GroupTypes> = HostMeta<G> & { data: G['state'] }

/** One room has an authoritative host, active players, players waiting for
 * the next game, and read-only displays. The app supplies the game rules.
 * Neither the app's view projector nor ordinary peers receive seat tokens. */
export interface GroupRules<G extends GroupTypes> {
  namespace: string
  maxPlayers: number
  maxViewers?: number
  codeLength?: number
  peerOptions?: Pick<PeerOptions, 'host' | 'port' | 'secure' | 'path'>
  relayUrl?: string
  verifyRelay?: VerifyRelay
  load: (key: string) => unknown
  save: (key: string, room: GroupSave<G> | null) => void
  validatePlayer: (player: G['player']) => string
  validateSettings: (settings: G['settings']) => string
  /** Only public settings belong in this key. */
  queueKey: (settings: G['settings']) => string
  empty: () => G['state']
  restore: (value: GroupSave<G>) => G['state'] | null
  players: (state: G['state']) => { active: number; queued: number }
  start: (host: Create<G>, guest: G['player']) => G['state']
  enqueue: (state: G['state'], guest: G['player']) => void
  remove: (state: G['state'], index: number) => void
  /** Swap the new seat zero with a connected successor after the host leaves. */
  promote: (state: G['state'], index: number) => void
  finished: (state: G['state']) => boolean
  restart: (state: G['state'], settings?: G['settings']) => G['state'] | null
  /** Return true for a full sync, false to ignore, or an event for active players only. */
  act: (state: G['state'], seat: number, action: G['action']) => boolean | G['event']
  deadline?: (state: G['state']) => number | undefined
  expire?: (state: G['state']) => void
  /** Public snapshots are generated separately for each authenticated role. */
  project: (state: G['state'], viewer: Viewer) => G['view']
  validView: (view: Snapshot<G>, viewer: Viewer) => boolean
  validEvent: (value: unknown) => value is G['event']
  /** A mirror receives only local, display-safe snapshots. */
  mirror?: (view: G['view'], invite?: string) => G['state'] | null
  /** Ordered high-frequency updates skip the sender and batch storage writes.
   * Use a distinct type outside the reserved control and response names. */
  isStream: (value: unknown) => value is G['stream']
  stream: (state: G['state'], seat: number | 'mirror', update: G['stream']) => boolean
}

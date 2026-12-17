import type { Peer, DataConnection } from 'peerjs'
import { RelayCanceled } from './feedback'
import { expireSignalingChannel, sendSignalingOffer } from './signaling'
import { digest, digestPattern, failure, label, nextReply, post, result } from './relay-admission'
import { relayIceConfiguration } from './rtc'
import { verifyRelayPlayer } from './turnstile'

export type VerifyRelay = typeof verifyRelayPlayer
type Options = { namespace: string; relayUrl?: string; verifyRelay?: VerifyRelay }
type Join = { type: string; token?: string }
type Purpose = 'join' | 'joinPublic' | 'resume' | 'watch'
type Grant = { peer: string; purpose: Purpose; token?: string; config: RTCConfiguration }
type Fields = Record<string, string>
export const verificationWindow = 240_000
const windowReset = 61_000

export function relayMessage(error?: unknown) {
  return error instanceof RelayCanceled
    ? 'The backup connection was canceled. Try again when both screens are ready.'
    : 'The backup connection couldn’t open. Keep the game open on both screens and try again, or switch networks.'
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

// Multiple guests can arrive together. Never stack verification dialogs on
// the host. Reject an abandoned request immediately, even if another is open.
let queue = Promise.resolve()
function verifyOne(verify: VerifyRelay, sitekey: string, binding: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const job = queue.then(() => {
    signal.throwIfAborted()
    return verify(sitekey, binding, signal)
  })
  queue = job.then(() => {}, () => {})
  return new Promise<string>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

// The Worker enforces per-IP quotas shared by all games. One household
// with seven guests and a display may hit the credential window even when
// every link has its own valid admission. Wait once, never bypass a quota.
async function admit(base: string, path: string, fields: Fields, signal: AbortSignal) {
  const response = await post(base, path, fields, signal)
  if (response.status !== 429) return result(response)
  await wait(windowReset, signal)
  return result(await post(base, path, fields, signal))
}

async function redeem(
  base: string, match: string, session: string, sitekey: string,
  signal: AbortSignal, verify: VerifyRelay = verifyRelayPlayer,
) {
  if (typeof session !== 'string' || !session || !match || typeof sitekey !== 'string' || !sitekey) throw failure()
  const seat = { match, session }
  const binding = await digest(match + ':' + session)
  for (let attempt = 0; attempt <= 1; attempt++) {
    const turnstileToken = await verifyOne(verify, sitekey, binding, signal)
    signal.throwIfAborted()
    let issued = await post(base, 'ticket', seat, signal)
    // A fast host can finish before the joining device claims its seat.
    for (let delay = 1000; issued.status === 409; delay = Math.min(delay * 2, 8000)) {
      await wait(delay, signal)
      issued = await post(base, 'ticket', seat, signal)
    }
    if (issued.status !== 429) {
      const { ticket } = await result(issued)
      if (typeof ticket !== 'string' || !ticket) throw failure()
      const response = await post(base, 'credentials', { ...seat, ticket, turnstileToken }, signal)
      if (response.status !== 429) return relayIceConfiguration((await result(response)).iceServers)
    }
    // Tickets expire after one minute and verification tokens are single-use.
    if (!attempt) await wait(windowReset, signal)
  }
  throw failure()
}

export function groupRelay(options: Options) {
  const game = options.namespace + '-v1'
  const endpoint = options.relayUrl
  async function requestMatchRelay(peer: Peer, target: string, join: Join, lifetime: AbortSignal) {
    const base = endpoint!
    const purpose = join.type
    const seatSecret = join.type === 'resume' ? join.token ?? '' : ''
    const exchange = new AbortController()
    const signal = AbortSignal.any([lifetime, exchange.signal, AbortSignal.timeout(verificationWindow)])
    const secret = crypto.randomUUID()
    const commitment = await digest(secret)
    const proof = seatSecret ? await digest(commitment + ':' + seatSecret) : ''
    try {
      const [match] = await Promise.all([
        nextReply(
          peer,
          target,
          game,
          commitment,
          'offer',
          AbortSignal.any([signal, AbortSignal.timeout(windowReset + 25_000)]),
        ),
        Promise.resolve().then(() =>
          sendSignalingOffer(peer, target, label, { phase: 'request', game, purpose, commitment, proof }),
        ),
      ])
      const [readyMatch, config] = await Promise.all([
        nextReply(peer, target, game, commitment, 'ready', signal),
        (async () => {
          const { session, sitekey } = await admit(base, 'join', { match, secret }, signal)
          return redeem(base, match, session, sitekey, signal, options.verifyRelay)
        })(),
      ])
      if (readyMatch !== match) throw failure()
      return { config, match }
    } catch (error) {
      if (!lifetime.aborted && peer.open) {
        try {
          sendSignalingOffer(peer, target, label, { phase: 'cancel', game, purpose, commitment })
        } catch {
          /* The host also has a deadline. */
        }
      }
      throw error
    } finally {
      exchange.abort()
    }
  }

  // Each host keeps separate, single-use approvals for its different guests.
  // SDP metadata is visible to signaling, so prove a resume without exposing
  // the saved seat token, a name, an answer or any other game data.
  function relayHost(peer: Peer, host: HostInfo, lifetime: AbortSignal) {
    const grants = new Map<string, Grant>()
    const pending = new Map<string, { commitment: string; abort: AbortController }>()
    const expirations = new Map<string, ReturnType<typeof setTimeout>>()
    const forget = (match: string) => {
      clearTimeout(expirations.get(match))
      expirations.delete(match)
      grants.delete(match)
    }
    lifetime.addEventListener('abort', () => {
      for (const key of grants.keys()) forget(key)
    }, { once: true })
    return (ch: DataConnection, accept: (approved?: Approved) => void) => {
      const m = ch.metadata
      if (ch.label !== label) {
        if (m?.relayMatch === undefined) return accept()
        const grant = grants.get(m.relayMatch)
        if (
          !grant ||
          grant.peer !== ch.peer ||
          m.app !== game ||
          grant.purpose !== m.type ||
          !host.permits(grant.purpose) ||
          (grant.token && !host.guests.includes(grant.token))
        )
          return ch.close()
        forget(m.relayMatch)
        // PeerJS is about to generate the answer. Change only this connection.
        try {
          ch.peerConnection.setConfiguration(grant.config)
        } catch {
          return ch.close()
        }
        return accept({ purpose: grant.purpose, token: grant.token })
      }
      expireSignalingChannel(ch)
      if (
        !endpoint ||
        lifetime.aborted ||
        m?.game !== game ||
        typeof m.commitment !== 'string' ||
        !digestPattern.test(m.commitment)
      )
        return
      const { commitment, purpose } = m
      const current = pending.get(ch.peer)
      if (m.phase === 'cancel' && current?.commitment === commitment) {
        current?.abort.abort()
        return
      }
      if (
        m.phase !== 'request' ||
        current ||
        pending.size >= 8 ||
        !ch.peer.startsWith(game + '-') || !/^[A-Z2-9]{24}$/.test(ch.peer.slice(game.length + 1))
      )
        return
      const reply = (phase: string, match = '') =>
        sendSignalingOffer(peer, ch.peer, label, { phase, game, commitment, match })
      const abort = new AbortController()
      pending.set(ch.peer, { commitment, abort })
      const signal = AbortSignal.any([lifetime, abort.signal, AbortSignal.timeout(verificationWindow)])
      void (async () => {
        if (!host.permits(purpose)) throw failure()
        let token: string | undefined
        if (purpose === 'resume') {
          for (const saved of host.guests) {
            if ((await digest(commitment + ':' + saved)) === m.proof) {
              token = saved
              break
            }
          }
          if (!token) throw failure()
        }
        const { match, session, sitekey } = await admit(endpoint, 'matches', {
          game, hostPeer: peer.id, guestPeer: ch.peer, guestCommitment: commitment,
        }, signal)
        signal.throwIfAborted()
        if (!match || typeof match !== 'string' || !session || typeof session !== 'string') throw failure()
        reply('offer', match)
        const config = await redeem(endpoint, match, session, sitekey, signal, options.verifyRelay)
        signal.throwIfAborted()
        grants.set(match, { peer: ch.peer, purpose, token, config })
        // The other screen may still be verifying when this one finishes.
        expirations.set(match, setTimeout(() => forget(match), verificationWindow))
        reply('ready', match)
      })()
        .catch((error) => {
          if (!lifetime.aborted && !abort.signal.aborted && peer.open) {
            try {
              reply(error instanceof RelayCanceled ? 'canceled' : 'denied')
            } catch {
              /* Peer left. */
            }
          }
        })
        .finally(() => pending.delete(ch.peer))
    }
  }

  function connectGuest(
    peer: Peer,
    target: string,
    join: Join,
    approval?: { config: RTCConfiguration; match: string },
  ) {
    const original = peer.options.config
    try {
      if (approval) peer.options.config = approval.config
      // Keep binary chunking for large snapshots.
      return peer.connect(target, {
        reliable: true,
        metadata: {
          app: game,
          type: join.type,
          ...(approval && { relayMatch: approval.match }),
        },
      })
    } finally {
      peer.options.config = original
    }
  }

  return { relayHost, requestMatchRelay, connectGuest }
}

export type Approved = Pick<Grant, 'purpose' | 'token'>
type HostInfo = {
  guests: string[]
  permits: (purpose: Purpose) => boolean
}

// Control offers are observed by nextReply over signaling even when the
// browser can't open an RTC channel. They never carry game requests.
export function receiveOffer(ch: DataConnection) {
  if (ch.label === label) expireSignalingChannel(ch)
  else ch.close()
}

import { util, type DataConnection } from 'peerjs';

export const defaultRtcConfig: RTCConfiguration = {
  ...util.defaultConfig,
  iceServers: [...util.defaultConfig.iceServers, { urls: 'stun:stun.cloudflare.com:3478' }],
};

const directServers: RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

export const directRtcConfig: RTCConfiguration = { ...defaultRtcConfig, iceServers: directServers };

// Start the grace period when the host answers. A slow room lookup shouldn't cost either player a verification.
export function onDirectRouteStalled(pc: RTCPeerConnection, signal: AbortSignal, retry: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function answered() {
    if (!pc.remoteDescription || timer !== undefined) return;
    timer = setTimeout(() => {
      if (pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') retry();
    }, 6000);
  }
  pc.addEventListener('signalingstatechange', answered, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  answered();
}

export function relayIceConfiguration(iceServers: unknown): RTCConfiguration {
  const servers: RTCIceServer[] = [];
  if (Array.isArray(iceServers)) {
    for (const server of iceServers) {
      if (!server || typeof server.username !== 'string' || typeof server.credential !== 'string') continue;
      const urls = [server.urls].flat().filter((url): url is string =>
        typeof url === 'string' && /^turns?:[\w.-]+:\d+(\?transport=(udp|tcp))?$/i.test(url) && !/:53(?:\?|$)/.test(url));
      if (urls.length) servers.push({ urls, username: server.username, credential: server.credential });
    }
  }
  if (!servers.length) throw new Error('No usable relay servers.');
  return { ...directRtcConfig, iceServers: [...directServers, ...servers], iceTransportPolicy: 'relay' };
}

export function trackConnectionSetup(connection: DataConnection, host: boolean, signal: AbortSignal) {
  const pc = connection.peerConnection;
  let opened = false;
  let networkConnected = false;
  let gatheredRelay = false;
  let relayIssue = '';
  const onOpen = () => { opened = true; };
  const onIceState = (state: RTCIceConnectionState) => {
    if (state === 'connected' || state === 'completed') networkConnected = true;
  };
  connection.on('open', onOpen);
  connection.on('iceStateChanged', onIceState);
  signal.addEventListener('abort', () => {
    connection.off('open', onOpen);
    connection.off('iceStateChanged', onIceState);
  }, { once: true });
  pc.addEventListener('icecandidate', event => {
    if (event.candidate?.type === 'relay') gatheredRelay = true;
  }, { signal });
  pc.addEventListener('icecandidateerror', event => {
    if (!/^turns?:/i.test(event.url) || event.errorCode !== 701) return;
    // 701 covers reachability. Only some browsers identify a DNS failure.
    if (/host lookup|dns|name resolution/i.test(event.errorText)) {
      relayIssue = 'This device couldn’t look up a backup relay’s address.';
    } else if (!relayIssue) {
      relayIssue = 'This device couldn’t reach a backup relay.';
    }
  }, { signal });
  return () => {
    if (opened) return 'The devices connected, but game setup didn’t finish. Return to the game on both devices and try joining again.';
    if (!host && !pc.remoteDescription) return 'No reply arrived from the host. Ask them to keep the room open and share their current code.';
    if (networkConnected || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
      return 'Room found. The devices reached each other, but the game channel didn’t open. Keep both games on screen and try joining again.';
    }
    if (relayIssue && !gatheredRelay) return `Room found, but no direct connection opened. ${relayIssue} Try joining again.`;
    return 'Room found, but the devices couldn’t establish a game connection. Keep both games open and try joining again.';
  };
}

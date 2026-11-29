import type Peer from "peerjs";
import type { DataConnection } from "peerjs";

// Offer metadata arrives over signaling even if the two devices cannot open a data channel.
export function expireSignalingChannel(channel: DataConnection) {
  channel.on("error", () => {});
  const timer = setTimeout(() => channel.close(), 6000);
  channel.once("close", () => clearTimeout(timer));
}

export function sendSignalingOffer(peer: Peer, target: string, label: string, metadata: Record<string, string>) {
  expireSignalingChannel(peer.connect(target, { label, serialization: "json", metadata }));
}

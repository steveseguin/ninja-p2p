/**
 * Peer Registry
 *
 * Tracks all known peers in the VDO.Ninja room: their identity, skills,
 * status, and connection state. Emits events on changes so other layers
 * (MessageBus, dashboard) can react.
 *
 * Zero dependencies on stevesbot internals.
 */

import { EventEmitter } from "node:events";
import type { AgentProfile, AgentWorkState, AnnouncePayload, PeerIdentity, SkillUpdatePayload } from "./protocol.js";

// ── Types ────────────────────────────────────────────────────────────────────

export type PeerRecord = {
  streamId: string;
  uuid: string;
  identity: PeerIdentity | null;
  skills: string[];
  status: string;
  statusDetail: string;
  topics: string[];
  version: string;
  agentProfile: AgentProfile | null;
  work: AgentWorkState | null;
  connectedAt: number;
  lastSeenAt: number;
  connected: boolean;
  /** An announce has arrived on this connection, rather than an earlier session. */
  announced?: boolean;
};

function cloneWorkState(work: AgentWorkState): AgentWorkState {
  return {
    ...work,
    ...(work.owns ? { owns: [...work.owns] } : {}),
    ...(work.dirty ? { dirty: [...work.dirty] } : {}),
  };
}

export interface PeerRegistryEvents {
  "peer:join": (peer: PeerRecord) => void;
  "peer:leave": (peer: PeerRecord) => void;
  "peer:update": (peer: PeerRecord, field: string) => void;
}

// ── Class ────────────────────────────────────────────────────────────────────

export class PeerRegistry extends EventEmitter {
  /** streamId -> PeerRecord */
  private readonly peers = new Map<string, PeerRecord>();
  /** uuid -> streamId (reverse lookup, filled after announce) */
  private readonly uuidToStream = new Map<string, string>();

  /** Add or re-activate a peer when a WebRTC connection opens. */
  addPeer(streamId: string, uuid: string): PeerRecord {
    // This argument is a transport UUID, not an interchangeable stream ID.
    const mappedStreamId = this.uuidToStream.get(uuid);
    const existingByUuid = mappedStreamId === undefined ? undefined : this.peers.get(mappedStreamId);
    const existing = this.peers.get(streamId);
    if (existing) {
      const duplicateForUuid = existingByUuid;
      if (duplicateForUuid && duplicateForUuid !== existing) {
        this.peers.delete(duplicateForUuid.streamId);
        this.uuidToStream.delete(duplicateForUuid.uuid);
      }
      if (!existing.connected || existing.uuid !== uuid) existing.announced = false;
      if (existing.uuid !== uuid) this.uuidToStream.delete(existing.uuid);
      existing.uuid = uuid;
      existing.connected = true;
      existing.connectedAt = Date.now();
      existing.lastSeenAt = Date.now();
      this.uuidToStream.set(uuid, streamId);
      this.emit("peer:join", existing);
      return existing;
    }

    if (existingByUuid) {
      // SDK metadata can arrive after a UUID-only connection notification.
      // Promote that placeholder without allowing a resolved identity to switch.
      if (existingByUuid.streamId === uuid && streamId !== uuid) {
        this.rekeyPeer(uuid, streamId);
      }
      if (!existingByUuid.connected) existingByUuid.announced = false;
      existingByUuid.connected = true;
      existingByUuid.connectedAt = Date.now();
      existingByUuid.lastSeenAt = Date.now();
      this.uuidToStream.set(uuid, existingByUuid.streamId);
      this.emit("peer:join", existingByUuid);
      return existingByUuid;
    }

    const peer: PeerRecord = {
      streamId,
      uuid,
      identity: null,
      skills: [],
      status: "online",
      statusDetail: "",
      topics: [],
      version: "",
      agentProfile: null,
      work: null,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      connected: true,
    };
    this.peers.set(streamId, peer);
    this.uuidToStream.set(uuid, streamId);
    this.emit("peer:join", peer);
    return peer;
  }

  /** Mark a peer as disconnected but keep its record (for offline queueing). */
  markDisconnected(identifier: string): PeerRecord | undefined {
    const peer = this.resolve(identifier);
    if (!peer) return undefined;
    // One logical disconnect can surface through several SDK paths. A leave
    // event represents the state transition, not every low-level notification.
    if (!peer.connected) return peer;
    peer.connected = false;
    peer.lastSeenAt = Date.now();
    this.emit("peer:leave", peer);
    return peer;
  }

  /** Fully remove a peer record. */
  removePeer(identifier: string): boolean {
    const peer = this.resolve(identifier);
    if (!peer) return false;
    this.peers.delete(peer.streamId);
    this.uuidToStream.delete(peer.uuid);
    this.emit("peer:leave", peer);
    return true;
  }

  /** Rename a temporary UUID record; refuse an occupied stream ID without merging identities. */
  rekeyPeer(identifier: string, streamId: string): PeerRecord | undefined {
    const peer = this.resolve(identifier);
    if (!peer) return undefined;
    if (peer.streamId === streamId) return peer;

    const existing = this.peers.get(streamId);
    if (existing && existing !== peer) {
      return undefined;
    }

    this.peers.delete(peer.streamId);
    peer.streamId = streamId;
    this.peers.set(streamId, peer);
    this.uuidToStream.set(peer.uuid, streamId);
    this.emit("peer:update", peer, "rekey");
    return peer;
  }

  /** Update identity and skills from an announce message. */
  updateFromAnnounce(identifier: string, identity: PeerIdentity, announce: AnnouncePayload): PeerRecord | undefined {
    const peer = this.resolve(identifier);
    if (!peer) return undefined;
    peer.identity = identity;
    peer.announced = true;
    peer.skills = announce.skills ?? [];
    peer.status = announce.status ?? "online";
    peer.statusDetail = announce.statusDetail ?? "";
    peer.topics = announce.topics ?? [];
    peer.version = announce.version ?? "";
    peer.agentProfile = announce.agent ?? null;
    peer.work = announce.work ? cloneWorkState(announce.work) : null;
    peer.lastSeenAt = Date.now();
    this.emit("peer:update", peer, "announce");
    return peer;
  }

  /** Update skills/status from a skill_update message. */
  updateFromSkillUpdate(identifier: string, update: SkillUpdatePayload): PeerRecord | undefined {
    const peer = this.resolve(identifier);
    if (!peer) return undefined;
    peer.skills = update.skills ?? peer.skills;
    peer.status = update.status ?? peer.status;
    peer.statusDetail = update.statusDetail ?? peer.statusDetail;
    peer.agentProfile = update.agent ?? peer.agentProfile;
    if (update.work === null) {
      peer.work = null;
    } else if (update.work !== undefined) {
      peer.work = cloneWorkState(update.work);
    }
    peer.lastSeenAt = Date.now();
    this.emit("peer:update", peer, "skill_update");
    return peer;
  }

  /** Record a heartbeat (ping/pong/any message). */
  touch(identifier: string): void {
    const peer = this.resolve(identifier);
    if (peer) peer.lastSeenAt = Date.now();
  }

  /** Get a peer by streamId or uuid. */
  getPeer(identifier: string): PeerRecord | undefined {
    return this.resolve(identifier);
  }

  /** Resolve a streamId or uuid to a PeerRecord. */
  private resolve(identifier: string): PeerRecord | undefined {
    const direct = this.peers.get(identifier);
    if (direct) return direct;
    const streamId = this.uuidToStream.get(identifier);
    if (streamId) return this.peers.get(streamId);
    return undefined;
  }

  /** Check if a peer is connected. */
  isConnected(identifier: string): boolean {
    return this.resolve(identifier)?.connected ?? false;
  }

  /** Get all currently connected peers. */
  getConnectedPeers(): PeerRecord[] {
    return [...this.peers.values()].filter((p) => p.connected);
  }

  /** Get all known peers (including disconnected). */
  getAllPeers(): PeerRecord[] {
    return [...this.peers.values()];
  }

  /** Get the number of connected peers. */
  get connectedCount(): number {
    let count = 0;
    for (const p of this.peers.values()) {
      if (p.connected) count++;
    }
    return count;
  }

  /** Get streamId from a uuid. */
  streamIdForUuid(uuid: string): string | undefined {
    return this.uuidToStream.get(uuid);
  }

  /** Prune peers that haven't been seen for longer than staleness threshold. */
  pruneStale(maxAgeMs: number): PeerRecord[] {
    const now = Date.now();
    const pruned: PeerRecord[] = [];
    for (const peer of this.peers.values()) {
      if (!peer.connected && now - peer.lastSeenAt > maxAgeMs) {
        this.peers.delete(peer.streamId);
        this.uuidToStream.delete(peer.uuid);
        pruned.push(peer);
      }
    }
    return pruned;
  }

  /** Clear all records. */
  clear(): void {
    this.peers.clear();
    this.uuidToStream.clear();
  }

  /** Snapshot for serialization (dashboard, status tools). */
  toJSON(): object[] {
    return [...this.peers.values()].map((p) => ({
      streamId: p.streamId,
      name: p.identity?.name ?? p.streamId,
      role: p.identity?.role ?? "unknown",
      skills: p.skills,
      status: p.status,
      statusDetail: p.statusDetail,
      agentProfile: p.agentProfile,
      work: p.work,
      connected: p.connected,
      connectedAt: p.connectedAt,
      lastSeenAt: p.lastSeenAt,
    }));
  }
}

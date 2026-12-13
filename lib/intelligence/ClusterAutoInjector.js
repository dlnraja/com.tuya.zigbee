'use strict';

/**
 * P3578 ClusterAutoInjector - runtime injection of ZCL clusters that Homey's interview missed.
 *
 * Mechanism (zigbee-clusters 2.x lib/Endpoint.js): Endpoint.handleZCLFrame() throws
 * 'cluster_unavailable' for a server->client frame whose cluster has no instance in
 * endpoint.clusters, and Endpoint.handleFrame() then answers the device with a Default Response
 * carrying an error status. Some sleepy Tuya/HOBEIAN sensors stop reporting after repeated NAKs
 * (forum 140352 #2307, ZG-204Z, P3573). The interview only instantiates descriptor.inputClusters.
 *
 * Fix: a non-destructive handleFrame tap (BidirectionalButtonState.wrapHandleFrame chain, same as
 * P3573) sees the frame BEFORE zigbee-clusters. When the cluster class is registered
 * (Cluster.getCluster) but missing on that endpoint, we instantiate it once
 * (new ClusterClass(endpoint), exactly what Endpoint's constructor does) and add no-op handlers for
 * server->client commands, so zigbee-clusters parses the frame and answers SUCCESS instead of a NAK.
 * Cross-checks: Z2M herdsman handles any cluster dynamically (no interview gate); ZHA quirks v2
 * ".adds(Cluster)" / replaces; deCONZ DDF "fingerprint"-less items bound by cluster id.
 * Never Cluster.addCluster() (registry is global), never binds, never sends anything itself.
 */

const { WATCHED_CLUSTERS, ALT_NAMES } = require('./constants');

const MAX_INJECTIONS = 16;
const MAX_MISSING_KEYS = 32;
const FC_DIRECTION_TO_CLIENT = 0x08;

function hexId(id) { return `0x${  Number(id).toString(16).padStart(4, '0')}`; }

function present(endpoint, clusterId, name) {
  const c = endpoint && endpoint.clusters;
  if (!c) { return false; }
  if (name && c[name]) { return true; }
  return (ALT_NAMES[clusterId] || []).some((n) => !!c[n]);
}

/** Add on<Command> no-ops for server->client commands the instance does not handle. */
function installNoopHandlers(instance, ClusterClass) {
  let cmds = {};
  try { cmds = ClusterClass.commands || {}; } catch (_e) { cmds = {}; }
  let n = 0;
  for (const [name, def] of Object.entries(cmds)) {
    if (!def || def.direction === 'DIRECTION_CLIENT_TO_SERVER' || def.direction === 0) { continue; }
    const h = `on${  name.charAt(0).toUpperCase()  }${name.slice(1)}`;
    if (typeof instance[h] !== 'function') { instance[h] = () => undefined; n++; }
  }
  return n;
}

class ClusterAutoInjector {
  /**
   * @param {object} opts { zclNode, getClusterClass(id) -> class|null, onInjected(info), log }
   */
  constructor(opts = {}) {
    this.zclNode = opts.zclNode || null;
    this.getClusterClass = opts.getClusterClass || (() => null);
    this.onInjected = opts.onInjected || (() => {});
    this.log = opts.log || (() => {});
    this.injected = new Map(); // 'ep:cluster' -> { ep, cluster, name, frames, ts }
    this.missingSeen = new Map(); // 'ep:cluster' -> count (cluster class unknown / endpoint missing)
  }

  isMissing(ep, clusterId) {
    const name = WATCHED_CLUSTERS[clusterId];
    const endpoint = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[ep];
    if (!name || !endpoint) { return false; }
    return !present(endpoint, clusterId, name);
  }

  /**
   * Inspect one raw frame (before zigbee-clusters). Returns the injected instance or null.
   * Pure inspection + at most one object creation per (ep, cluster). Never throws.
   */
  inspect(ep, clusterId, frame) {
    try {
      const key = `${ep  }:${  clusterId}`;
      const prev = this.injected.get(key);
      if (prev) { prev.frames++; return null; }
      if (!WATCHED_CLUSTERS[clusterId]) { return null; }
      if (!frame || frame.length < 3) { return null; }
      if ((frame[0] & FC_DIRECTION_TO_CLIENT) === 0) { return null; } // client->server: bindings, not ours
      const endpoint = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[ep];
      if (!endpoint) { this.noteMissing(key); return null; }
      if (present(endpoint, clusterId, WATCHED_CLUSTERS[clusterId])) { return null; }
      if (this.injected.size >= MAX_INJECTIONS) { return null; }
      const C = this.getClusterClass(clusterId);
      if (typeof C !== 'function') { this.noteMissing(key); return null; }
      const instance = new C(endpoint);
      const name = C.NAME || WATCHED_CLUSTERS[clusterId];
      installNoopHandlers(instance, C);
      if (!endpoint.clusters) { endpoint.clusters = {}; }
      endpoint.clusters[name] = instance;
      const info = { ep, cluster: clusterId, name, frames: 1, ts: Date.now(), instance };
      this.injected.set(key, info);
      this.log(`injected missing cluster ${  name  } (${  hexId(clusterId)  }) on EP${  ep}`);
      try { this.onInjected(info); } catch (_e) { /* never blocks */ }
      return instance;
    } catch (e) {
      this.log(`inspect error ${  e && e.message}`);
      return null;
    }
  }

  noteMissing(key) {
    if (!this.missingSeen.has(key) && this.missingSeen.size >= MAX_MISSING_KEYS) { this.missingSeen.delete(this.missingSeen.keys().next().value); }
    this.missingSeen.set(key, (this.missingSeen.get(key) || 0) + 1);
  }

  /** Re-create persisted injections at init (no frame needed). */
  restore(list) {
    let n = 0;
    for (const it of Array.isArray(list) ? list.slice(0, MAX_INJECTIONS) : []) {
      const ep = Number(it && it.ep); const cl = Number(it && it.cluster);
      if (!Number.isInteger(ep) || !Number.isInteger(cl) || !WATCHED_CLUSTERS[cl]) { continue; }
      if (this.inspect(ep, cl, Buffer.from([FC_DIRECTION_TO_CLIENT | 0x10, 0, 0x0A]))) { n++; }
    }
    return n;
  }

  list() {
    return [...this.injected.values()].map((i) => ({ ep: i.ep, cluster: i.cluster, name: i.name, frames: i.frames }));
  }
}

module.exports = { ClusterAutoInjector, installNoopHandlers, hexId, MAX_INJECTIONS };

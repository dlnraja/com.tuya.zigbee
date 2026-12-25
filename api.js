// WHY(P3439): every key of module.exports is an API endpoint for Homey; the old
// `_flowRemap` helper key logged "api endpoint _flowRemap is missing a specification" on each boot.
async function flowRemap(homey, body, forceDry) {
  const { planRemap, applyPlanToClone } = require('./lib/flow-remap/FlowRemapPlanner');
  const { FLOW_CONVERTER, writesEnabled, CONFIRM_TOKEN, BACKUP_MAX } = require('./lib/flow-remap/constants');
  const capMap = require('./lib/flow-remap/capability-map.json');
  const oldId = body.oldId;
  const newId = body.newId;
  const dryRun = forceDry || body.dryRun !== false;
  const confirm = body.confirm;

  const flowManager = homey.flow || {};
  let flows = {};
  let advancedFlows = {};
  let listError = null;
  const canList = typeof flowManager.getFlows === 'function';
  if (canList) {
    try {
      flows = (await flowManager.getFlows()) || {};
      try { advancedFlows = (await flowManager.getAdvancedFlows()) || {}; }
      catch (_e) { advancedFlows = {}; }
    } catch (err) {
      listError = err && err.message ? err.message : String(err);
      flows = {};
      advancedFlows = {};
    }
  } else {
    listError = 'ManagerFlow.getFlows is not available in this app (no homey:manager:api).';
  }

  const plan = planRemap({ flows, advancedFlows, oldId, newId, capMap, dryRun, confirm });
  plan.flowConverter = FLOW_CONVERTER;
  if (listError) {
    plan.listError = listError;
    plan.guidance = 'This device app does not request the Web API permission. For a full remap of Flows, Advanced Flows, timers and Insights, use the optional Flow Converter app (preview first). ' + FLOW_CONVERTER.forum;
  }
  if (!plan.ok) {return plan;}

  const wantWrite = !dryRun && confirm === CONFIRM_TOKEN;
  if (!wantWrite) {
    return plan;
  }
  if (!writesEnabled((homey.app && homey.settings) ? { flow_remap_writes_enabled: homey.settings.get && homey.settings.get('flow_remap_writes_enabled') } : {})) {
    plan.applyAllowed = false;
    plan.dryRun = true;
    plan.error = 'Flow remap writes are disabled (kill switch). Use Flow Converter or enable writes only after a documented store-review decision.';
    return plan;
  }
  if (typeof flowManager.updateFlow !== 'function') {
    plan.applyAllowed = false;
    plan.dryRun = true;
    plan.error = 'Cannot write flows from this app. Use Flow Converter.';
    return plan;
  }

  // Bounded backup of the JSON we are about to change
  try {
    const backup = {
      at: new Date().toISOString(),
      oldId,
      newId,
      standard: plan.standard,
      advanced: plan.advanced,
    };
    const prev = (homey.settings && typeof homey.settings.get === 'function' && homey.settings.get('flow_remap_backups')) || [];
    const next = [backup].concat(Array.isArray(prev) ? prev : []).slice(0, BACKUP_MAX);
    if (homey.settings && typeof homey.settings.set === 'function') {
      await homey.settings.set('flow_remap_backups', next);
    }
  } catch (_e) { /* backup is best-effort */ }

  let flowsUpdated = 0;
  let advancedFlowsUpdated = 0;
  for (const item of plan.standard) {
    const flow = flows[item.id] || Object.values(flows).find((f) => f && f.id === item.id);
    if (!flow) {continue;}
    const patched = applyPlanToClone(flow, oldId, newId, capMap);
    await flowManager.updateFlow({
      id: item.id,
      flow: { trigger: patched.trigger, actions: patched.actions, conditions: patched.conditions },
    });
    flowsUpdated++;
  }
  if (typeof flowManager.updateAdvancedFlow === 'function') {
    for (const item of plan.advanced) {
      const af = advancedFlows[item.id] || Object.values(advancedFlows).find((f) => f && f.id === item.id);
      if (!af) {continue;}
      const patched = applyPlanToClone(af, oldId, newId, capMap);
      await flowManager.updateAdvancedFlow({ id: item.id, advancedflow: { cards: patched.cards } });
      advancedFlowsUpdated++;
    }
  }
  return {
    success: true,
    dryRun: false,
    flowsUpdated,
    advancedFlowsUpdated,
    flowConverter: FLOW_CONVERTER,
  };
}

module.exports = {
  /**
   * Fetch all devices configured in this Homey Pro.
   * Returns a lightweight array for use in settings dropdown menus.
   * Uses native Homey SDK3 APIs - no dependency on homey-api.
   */
  async getDevices({ homey }) {
    try {
      const driverList = homey.drivers.getDrivers();
      const allDevices = [];

      for (const driverId of Object.keys(driverList)) {
        const driver = driverList[driverId];
        let devices;
        try {
          devices = driver.getDevices();
        } catch (_e) {
          continue;
        }
        for (const device of Object.values(devices || {})) {
          let zoneName = '';
          try {
            const z = typeof device.getZone === 'function' ? device.getZone() : null;
            if (z && typeof z.getName === 'function') zoneName = z.getName() || '';
            else if (typeof z === 'string') zoneName = z;
          } catch (_z) { /* zone optional - never block settings */ }
          let name = '';
          let id = '';
          let dId = driverId;
          let dUri = '';
          try { id = device.getId(); } catch (_i) { continue; }
          try { name = device.getName() || id; } catch (_n) { name = id; }
          try {
            const d = device.getDriver && device.getDriver();
            if (d) {
              dId = (d.getId && d.getId()) || driverId;
              dUri = (d.getUri && d.getUri()) || '';
            }
          } catch (_d) { /* soft */ }
          let extra = { available: true, className: '', capabilities: [], manufacturerName: '', productId: '', ieeeAddress: '' };
          try {
            const data = (typeof device.getData === 'function' && device.getData()) || {};
            extra = {
              available: typeof device.getAvailable === 'function' ? device.getAvailable() : true,
              className: typeof device.getClass === 'function' ? device.getClass() : '',
              capabilities: typeof device.getCapabilities === 'function' ? device.getCapabilities() : [],
              manufacturerName: data.manufacturerName || data.manufacturer || '',
              productId: data.productId || data.modelId || '',
              ieeeAddress: data.ieeeAddress || data.ieee || data.ieeeAddr || data.deviceIeeeAddress || '',
            };
          } catch (_e) { /* optional enrich */ }
          allDevices.push({
            id,
            name,
            zoneName,
            driverId: dId,
            driverUri: dUri,
            ...extra,
          });
        }
      }

      return allDevices.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    } catch (err) {
      homey.error('[FlowRepair API] Failed to fetch devices:', err);
      // P2623: never throw hard - empty list keeps settings UI usable
      return [];
    }
  },

  /**
   * WHY: Settings spider map (Z2M-style) for this app's Zigbee devices.
   * HOW: Passive snapshot - last-hop LQI/RSSI already on zclNode; no ZDO Mgmt_LQI.
   * WHO: MASTER_ONLY Homey settings page. Homey Pro 2023 has no app-visible route table.
   * WHEN: User opens App Settings and taps Refresh.
   * AGAINST: Active neighbor scans (mesh flood on sleepy battery nodes).
   */
  async getZigbeeMap({ homey }) {
    let ZigbeeMeshMap;
    try {
      ZigbeeMeshMap = require('./lib/features/ZigbeeMeshMap');
    } catch (err) {
      homey.error('[ZigbeeMeshMap] module missing:', err);
      return { nodes: [], edges: [], stats: {}, note: 'Zigbee map module unavailable', coordinatorId: 'homey' };
    }
    try {
      const app = homey.__tuyaApp;
      const snapshot = ZigbeeMeshMap.buildSnapshot(homey, {
        availabilityManager: app && app.availabilityManager,
      });
      if (app && app.networkTopologyCollector) {
        ZigbeeMeshMap.ingestCollector(app.networkTopologyCollector, snapshot);
      }
      return snapshot;
    } catch (err) {
      homey.error('[ZigbeeMeshMap] snapshot failed:', err);
      return { nodes: [], edges: [], stats: {}, note: `Zigbee map failed: ${err.message}`, coordinatorId: 'homey' };
    }
  },

  /**
   * WHY: Settings / pairing need WiFi devices currently advertising on LAN.
   * HOW: UDP cache (+ mDNS strategy) via AutonomousAdvertisingDiscovery.
   * WHO: Homey Pro user (local-first). Cloud not used.
   * WHEN: Settings refresh or pair lan_discover.
   */
  async getWifiLanMap({ homey, query }) {
    let hub;
    try {
      hub = require('./lib/discovery/AutonomousAdvertisingDiscovery');
    } catch (err) {
      homey.error('[WifiLanMap] module missing:', err);
      return { devices: [], stats: { total: 0 }, note: 'WiFi LAN map module unavailable' };
    }
    try {
      const app = homey.__tuyaApp || homey.app;
      const udp = app && app._tuyaUDPDiscovery;
      // P2623: light probe only on settings open path - TCP deep scan freezes Homey WebView
      const deep = query && (query.deep === '1' || query.deep === true || query.deep === 'true');
      if (udp && typeof hub.burstWifiProbe === 'function') {
        await hub.burstWifiProbe(udp, { durationMs: deep ? 4000 : 1200 }).catch(() => {});
        await new Promise((r) => setTimeout(r, deep ? 1000 : 200));
      }
      const snap = hub.buildWifiLanSnapshot(homey, { udpDiscovery: udp });
      if (!deep) {
        snap.note = (snap.note || 'LAN UDP snapshot') + ' (light scan - use deep=1 for TCP/6668)';
        return snap;
      }
      // P2411: optional TCP force (settings deep scan only)
      try {
        const { forceScanTcp6668 } = require('./lib/tuya-local/TuyaTcpForceScan');
        const tcp = await forceScanTcp6668({
          log: (...a) => homey.log?.(...a),
          concurrency: 24,
          timeoutMs: 250,
        });
        const byIp = new Map((snap.devices || []).map((d) => [d.ip, d]));
        for (const hit of tcp) {
          if (byIp.has(hit.ip)) {
            const row = byIp.get(hit.ip);
            row.source = `${row.source || 'udp'}+tcp6668`;
            row.advertising = true;
          } else {
            snap.devices.push({
              deviceId: '',
              ip: hit.ip,
              version: 'auto',
              source: 'tcp6668',
              advertising: true,
              paired: false,
              lastSeen: Date.now(),
            });
          }
        }
        snap.stats = snap.stats || {};
        snap.stats.tcpOpen = tcp.length;
        snap.stats.total = snap.devices.length;
        snap.note = (snap.note || '') + ' + TinyTuya TCP/6668 force scan.';
      } catch (_e) { /* non-fatal on constrained hosts */ }
      return snap;
    } catch (err) {
      homey.error('[WifiLanMap] snapshot failed:', err);
      return { devices: [], stats: { total: 0 }, note: `WiFi LAN map failed: ${err.message}` };
    }
  },


  /**
   * P3374 / t1016u: preview (default) or apply a device-id remap in flows.
   * Writes stay off unless FLOW_REMAP_WRITES=1, the setting is on, and the
   * user sends confirm=APPLY with dryRun=false. This device app does not
   * request homey:manager:api (store review would likely refuse it).
   * If ManagerFlow cannot list/update flows, return a read-only plan and
   * point to Flow Converter (optional third-party app).
   */
  async previewFlowRemap({ homey, query, body }) {
    const src = Object.assign({}, query || {}, body || {});
    return flowRemap(homey, src, true);
  },

  async getFlowRecoveryCandidates({ homey }) {
    const { findOrphanPairs } = require('./lib/flow-remap/OrphanDeviceMatcher');
    const { FLOW_CONVERTER } = require('./lib/flow-remap/constants');
    const devices = await module.exports.getDevices({ homey });
    return {
      candidates: findOrphanPairs(devices),
      flowConverter: FLOW_CONVERTER,
      writes: require('./lib/flow-remap/constants').writesEnabled(homey.app && typeof homey.app.getSettings === 'function' ? (await homey.app.getSettings().catch(() => ({}))) : {}),
    };
  },

  /**
   * Search and replace old device references with new ones
   * inside triggers, conditions, and actions of all Flows and Advanced Flows.
   * Dry-run by default. See previewFlowRemap.
   */
  /**
   * P2621 / P3695 - WiFi Fix-It inventory + redacted support bundle.
   * Matches GET /wifi-fix-it called by settings/index.html.
   */
  async getWifiFixIt({ homey }) {
    let WifiFixIt;
    try {
      WifiFixIt = require('./lib/wifi/WifiFixIt');
    } catch (err) {
      homey.error('[WifiFixIt] module missing:', err);
      throw new Error('WiFi Fix-It module unavailable');
    }
    try {
      return await WifiFixIt.runFixItChecks(homey, {});
    } catch (err) {
      homey.error('[WifiFixIt] failed:', err);
      throw new Error('WiFi Fix-It failed: ' + err.message);
    }
  },
  async replaceDevice({ homey, body }) {
    return flowRemap(homey, body || {}, false);
  },

};

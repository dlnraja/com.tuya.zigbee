'use strict';
const { localMsg } = require('../utils/LocalizedMessage');
const { lazy } = require('../utils/lazyRequire');
// v5.12.9: TuyaLocalDevice - Enhanced base class for Tuya WiFi local LAN control
// Uses the highly robust, rate-limited and queued TuyaLocalClient wrapper.
// Pattern from: tuya-local (HA), heszegi, rebtor, TinyTuya, Drenso/com.tuya2
const Homey = require('homey');
const TuyaLocalClient = lazy(() => require('./TuyaLocalClient'), { name: 'TuyaLocalClient' }); // P2931 lazy
const CapabilityMapCache = require('../utils/CapabilityMapCache');
const { getDeviceCache, removeDeviceCache } = require('../managers/DPCache');
// v9.0.40: SmartDivisorManager for WiFi devices with smartDivisor: true
const { smartParse } = require('../managers/SmartDivisorManager');
const { safeSetTimeout, safeClearTimeout, safeSetInterval, safeClearInterval } = require('../utils/safe-timers');
const { allowsCloudFallback, normalizeWiFiConnectionPolicy } = require('../wifi/WiFiConnectionPolicy');
const { resolveWiFiTransport, resolveLanFailureAction } = require('../wifi/LocalFirstResolver');
const {
  resolveCommandGapMs,
  resolveOfflineGraceMs,
  resolveSleepWindowMs,
  resolveFireAndForget,
} = require('./wifiLanReliabilitySettings');
const { mirrorIpPatch, healIpSettings, effectiveIp } = require('./LocalIpSettings'); // P3072

let UnifiedBatteryHandler;
try {
  UnifiedBatteryHandler = require('../battery/UnifiedBatteryHandler');
} catch (_e) {
  UnifiedBatteryHandler = null;
}

class TuyaLocalDevice extends Homey.Device {
  /** Override: capability-to-DP mappings [{capability, dp, toDevice, fromDevice}] */
  get capabilityMap() {
    // v9.0.40: Use centralized CapabilityMapCache (WeakMap) for GC-friendly caching
    const cached = CapabilityMapCache.get(this);
    if (cached) {return cached;}

    if (this.dpMappings) {
      const map = [];
      for (const [dp, cfg] of Object.entries(this.dpMappings)) {
        if (cfg && cfg.capability) {
          const dpNum = isNaN(dp) ? dp : parseInt(dp, 10);
          map.push({
            capability: cfg.capability,
            dp: dpNum,
            toDevice: cfg.reverseTransform || ((v) => {
              if (cfg.divisor) {return v * cfg.divisor;}
              if (cfg.multiplier) {return v / cfg.multiplier;}
              return v;
            }),
            fromDevice: (v) => this._fromDeviceValue(cfg.capability, dpNum, cfg, v)
          });
        }
      }
      CapabilityMapCache.set(this, map);
      return map;
    }
    CapabilityMapCache.set(this, []);
    return [];
  }
  /** Override: protocol version (default auto-detect) */
  get protocolVersion() { return 'auto'; }

  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  /**
   * safeSetCapabilityValue - Hardened setter that checks _destroyed flag
   * Required by CORE_RULES R1: prevents crashes after device destroy
   */
  async safeSetCapabilityValue(capability, value) {
    if (this._destroyed) {return;}
    try {
      if (!this.hasCapability(capability)) {return;}
      const previousValue = this.getCapabilityValue(capability);
      const result = await this.setCapabilityValue(capability, value);

      // P2702 (forum 154077 #454, Andi): the stored value survives an app restart, so the
      // first live report after start compared against a pre-restart value and fired a
      // false "changed" trigger. The first value per capability since init only seeds the baseline.
      if (!this._capsSeededSinceInit) {this._capsSeededSinceInit = new Set();}
      const firstSinceInit = !this._capsSeededSinceInit.has(capability);
      this._capsSeededSinceInit.add(capability);

      // v9.2.0: Generic capability change trigger (Device Capabilities inspired)
      if (value !== previousValue && !firstSinceInit) {
        try {
          const app = this.homey?.app;
          if (app?.featureFlowCards?.triggerCapabilityChanged) {
            const deviceId = this.getData?.()?.id || this.getId?.();
            app.featureFlowCards.triggerCapabilityChanged(deviceId, capability, value, previousValue);
          }
        } catch (_e) { /* non-critical */ }
        // P3065 D7: Wi-Fi devices never reach CapabilityChangedFlowEmitter, so declared driver triggers
        // mapped by P2803 (e.g. wifi_door_lock locked/unlocked) fire from here. Soft, never blocks.
        try { void require('../flow/DeadFlowAutoWire').fireMappedTriggers(this, capability, value, previousValue).catch(() => {}); } catch (_e) { /* soft */ }
      }

      return result;
    } catch (err) {
      // Only log if not destroyed (avoid post-cleanup noise)
      if (!this._destroyed) {
        this.error(`[safeSet] ${capability} failed:`, err.message || err);
      }
    }
  }

  /**
   * v9.0.40: SDK3 isFirstInit() pattern - returns true only on first pairing
   * Use this for one-time setup actions (adding capabilities, initial configuration)
   * that should not repeat on every app restart.
   * @returns {boolean}
   */
  isFirstInit() {
    if (this.getStoreValue('_isFirstInitDone')) {return false;}
    this.setStoreValue('_isFirstInitDone', true).catch(() => {});
    return true;
  }

  getWiFiConnectionPolicy() {
    const stored = this.getStoreValue?.('wifi_connection_policy') || this.getStoreValue?.('wifiConnectionPolicy') || {};
    return normalizeWiFiConnectionPolicy(stored);
  }

  _allowsCloudKeyRecovery() {
    if (allowsCloudFallback(this.getWiFiConnectionPolicy())) {return true;}
    // Key-only sync (never cloud control): the user explicitly linked a Smart Life account
    // via User Code + QR. Opt-out with app setting tuya_auto_key_refresh = false.
    try {
      const sess = this.homey.settings.get('tuya_sharing_session');
      const optOut = this.homey.settings.get('tuya_auto_key_refresh') === false;
      return !!(sess && sess.endpoint && sess.tokenInfo) && !optOut;
    } catch (_e) { return false; }
  }

  /**
   * P3072: every IP write (repair, key recovery, mDNS, LAN self-heal) lands in all the IP keys
   * this device has, so `ip` can no longer shadow a newer `ip_address` after a restart.
   */
  async setSettings(patch) {
    let next = patch;
    try {
      const current = (typeof this.getSettings === 'function' && this.getSettings()) || {};
      next = mirrorIpPatch(current, patch);
    } catch (_e) { next = patch; }
    return super.setSettings(next);
  }

  /** P3072: align IP keys once at boot without changing the IP the runtime already uses. */
  async _healIpSettingsOnce() {
    try {
      const patch = healIpSettings(this.getSettings() || {});
      if (patch) {
        this.log('[P3072] IP settings aligned on', effectiveIp(this.getSettings()));
        await super.setSettings(patch);
      }
    } catch (e) { this.log('[P3072] IP align skipped:', e && e.message); }
  }

  async onInit() {
    try { require('../metering/EstimatedMeteringFleet').installLater(this); } catch (_e) { /* P3593 estimated metering fallback, optional */ }
    // P2915: app-level UDP discovery starts lazily once the first WiFi device exists.
    try { this.homey.app?.ensureTuyaUDPDiscovery?.().catch?.(() => {}); } catch (_e) { /* soft */ }
    this.log('TuyaLocalDevice init:', this.getName());
    this._destroyed = false; // v9.0.40: Lifecycle guard
    this._connected = false;
    this._client = null;
    this._lastKnownDps = null; // v9.0.40: Cached DP values for offline mode
    // P2619: offline grace (com.tuyalocal) - brief TCP drops must not spam unavailable/flows
    this._offlineGraceTimer = null;
    this._unavailableGraceTimer = null;

    // v9.0.40: Initialize DP cache for offline fallback
    this._dpCache = getDeviceCache(this.getId());

    // v9.0.40: Warm up capability map cache
    CapabilityMapCache.warmup(this);

    // WHY(P2525 / T146735): Homey reboot must not force QR re-login for LAN WiFi -
    // restore device_id+local_key from store, then mirror settings->store, pin local_first.
    try {
      const { hydrateLocalCredentialsOnBoot } = require('../wifi/LocalCredentialPersist');
      const hyd = await hydrateLocalCredentialsOnBoot(this);
      if (hyd?.restore?.restored) {
        this.log('[P2525] LAN credentials restored after missing settings (reboot Contre quoi)');
      }
    } catch (e) {
      this.log('[P2525] credential hydrate skipped:', e.message);
    }
    await this._healIpSettingsOnce(); // P3072

    // P2704: drivers declare dpMappings as a getter that returns a NEW object on every read, so
    // quirks/registry enrichment below wrote into a throwaway copy, and the capability map had
    // already been warmed - every WiFiDPRegistry hint was inert. Pin one instance copy first.
    try {
      const snap = this.dpMappings;
      if (snap && typeof snap === 'object' && !Object.prototype.hasOwnProperty.call(this, 'dpMappings')) {
        Object.defineProperty(this, 'dpMappings', { value: { ...snap }, writable: true, configurable: true });
      }
    } catch (e) {
      this.log('[WIFI-INIT] dpMappings pin skipped:', e.message);
    }

    // P2367: WiFi quirks + DP enrichment (tuya-local / ZHA-quirk pattern)
    try {
      const { QuirkRegistry } = require('./TuyaQuirk');
      await QuirkRegistry.applyAll(this);
    } catch (e) {
      this.log('[WIFI-INIT] Quirk apply skipped:', e.message);
    }
    try {
      const { enrichWiFiDpMappings } = require('./WiFiDPRegistry');
      enrichWiFiDpMappings(this);
    } catch (e) {
      this.log('[WIFI-INIT] DP enrich skipped:', e.message);
    }
    // P2704: rebuild the capability map from the enriched instance mappings
    CapabilityMapCache.invalidate(this);

    for (const cap of this.capabilityMap) {
      if (!this.hasCapability(cap.capability)) {continue;}
      this.registerCapabilityListener(cap.capability, async (value) => {
        const dpValue = cap.toDevice ? cap.toDevice(value) : value;
        await this._setDP(cap.dp, dpValue, { capability: cap.capability, userAction: true });
      });
    }
    try {
      const { ensureOnoffListener } = require('../utils/OnoffAndSetpointGuard');
      const onoffMap = (this.capabilityMap || []).find((c) => c && c.capability === 'onoff');
      ensureOnoffListener(this, async (value) => {
        if (onoffMap) {
          const dpValue = onoffMap.toDevice ? onoffMap.toDevice(value) : value;
          await this._setDP(onoffMap.dp, dpValue, { capability: 'onoff', userAction: true });
          return;
        }
        await this._setDP(1, !!value, { capability: 'onoff', userAction: true });
      });
    } catch (e) {
      this.log('[P3384] onoff listener guard skipped:', e.message);
    }
    // v9.0.412 (P92.117): UNIVERSAL button.N UI listeners for WiFi devices -
    // same coverage as the Zigbee base (P92.114): press -> toggle gang DP.
    await Promise.resolve(this._registerButtonCapabilityListeners()).catch(err => this.log(`[BUTTON-INIT] [WARN] UI listeners error: ${err.message}`));
    await this._createDevice();
  }

  /**
   * v9.0.412 (P92.117): button.N UI listeners (WiFi/Tuya local).
   * Press -> toggle the matching gang DP (DP1..DP4 for gang 1..4).
   */
  async _registerButtonCapabilityListeners() {
    if (this._buttonCapListenersRegistered) { return; }
    this._buttonCapListenersRegistered = true;
    const caps = (typeof this.getCapabilities === 'function' && this.getCapabilities()) || [];
    for (const cap of caps) {
      const m = /^button\.(\d+)$/.exec(cap);
      if (!m) { continue; }
      const gang = parseInt(m[1], 10);
      try {
        this.registerCapabilityListener(cap, async () => {
          this.log(`[BUTTON-UI] ${cap} pressed (virtual)`);
          try {
            const gangCap = this.hasCapability(`onoff.gang${gang}`) ? `onoff.gang${gang}`
              : gang === 1 && this.hasCapability('onoff') ? 'onoff' : null;
            if (gangCap) {
              const current = this.getCapabilityValue(gangCap) === true;
              if (typeof this._setGangOnOff === 'function') {
                await this._setGangOnOff(gang, !current);
              } else if (typeof this._setDP === 'function') {
                await this._setDP(gang, !current);
              }
            }
          } catch (e) { this.log('[BUTTON-UI] action failed:', e.message); }
          return true;
        });
      } catch (e) {
        this.log(`[BUTTON-UI] could not register ${cap}: ${e.message}`);
      }
    }
  }

  async _createDevice(pendingSettings) {
    // P3072: inside onSettings Homey still returns the previous values from getSettings(),
    // so the new ones are passed in - otherwise a changed IP/key/protocol reconnected with the old.
    const settings = pendingSettings ? { ...this.getSettings(), ...pendingSettings } : this.getSettings();
    const deviceId = settings.device_id;
    const { normalizeLocalKey } = require('./UdpDiscoveryKeys');
    const localKey = normalizeLocalKey(settings.local_key || settings.device_key)
      || settings.local_key || settings.device_key;
    const ipAddress = settings.ip || settings.device_ip || settings.ip_address;

    // v9.1.0: Local-first transport resolution with verbose decision logging (tuya-local pattern)
    const discovered = this.safeApp?._tuyaUDPDiscovery?.getDevice?.(deviceId);
    const cloudHealth = (() => {
      try { return require('../wifi/CloudHealthState').getCloudHealthSnapshot(); }
      catch (_) { return {}; }
    })();
    const decision = resolveWiFiTransport({
      policy: this.getWiFiConnectionPolicy(),
      deviceId,
      localKey,
      ip: ipAddress,
      discoveredIp: discovered ? discovered.ip : null,
      hasCloudCredentials: this._hasCloudCredentials(),
      cloudRateLimited: cloudHealth.cloudRateLimited === true,
      cloudUnhealthy: cloudHealth.cloudUnhealthy === true,
    });
    this.log(`[LOCAL-FIRST] Transport decision: ${decision.transport.toUpperCase()} - ${decision.reason}`);

    if (decision.transport === 'none') {
      this.log('[LOCAL-FIRST] Device cannot be reached: no local credentials and no usable cloud fallback.');
      await this.setUnavailable(localMsg(this, 'local_creds_missing', 'Missing device credentials (device_id/local_key). Re-pair or use Repair.'));
      return;
    }
    if (decision.transport === 'cloud') {
      this.log('[LOCAL-FIRST] Cloud-only mode: local credentials missing but cloud fallback opted in. Control will be limited until local credentials are provided.');
      await this.setUnavailable(localMsg(this, 'local_creds_partial', 'Local credentials missing. Add device_id/local_key via Repair for full local control.'));
      return;
    }
    // P2408: solicit silent 3.5 devices before TCP connect
    try { await this.safeApp?._tuyaUDPDiscovery?.probeNow?.(); } catch (_e) { /* non-fatal */ }
    try {
      const version = settings.protocol_version || this.protocolVersion;
      const preferredFromUdp = discovered?.version || null;
      const isAuto = !version || version === 'auto';
      if (preferredFromUdp) {
        this.log(`[LOCAL-FIRST] UDP hinted protocol v${preferredFromUdp} - cascade starts there`);
      }
      // P2932: gateway sub-device (settings cid + gateway_id) - share the gateway socket.
      const subCid = settings.cid || settings.node_id || this.getStoreValue?.('cid');
      const gwId = settings.gateway_id || this.getStoreValue?.('gateway_id');
      if (subCid && gwId) {
        this._client = require('./TuyaGatewayHub').openChannel({
          id: gwId,
          key: settings.gateway_local_key || this.getStoreValue?.('gateway_local_key') || localKey,
          ip: settings.gateway_ip || this.getStoreValue?.('gateway_ip') || decision.ip || ipAddress || undefined,
          version: settings.gateway_protocol_version || this.getStoreValue?.('gateway_protocol_version') || (isAuto ? 'auto' : version),
          autoDetectProtocol: true,
          log: (...args) => this.log('[TUYA-GW]', ...args),
        }, subCid);
        this.log(`[LOCAL-FIRST] Sub-device cid=${subCid} via gateway ${gwId}`);
      } else
      {this._client = new TuyaLocalClient({
        id: deviceId,
        key: localKey,
        ip: decision.ip || ipAddress || undefined,
        version: isAuto ? 'auto' : version,
        preferredVersion: preferredFromUdp || (isAuto ? null : version),
        autoDetectProtocol: isAuto || version === 'auto',
        resolveIP: (id) => {
          if (this.homey && this.safeApp && this.safeApp?._tuyaUDPDiscovery) {
            const d = this.safeApp?._tuyaUDPDiscovery.getDevice(id);
            return d ? d.ip : null;
          }
          return null;
        },
        log: (...args) => this.log('[TUYA-TCP]', ...args),
        minCommandInterval: resolveCommandGapMs(settings),
        fireAndForget: resolveFireAndForget(settings),
        // P2700: optional per-device lock (thread 154077 #337) - absent setting = previous behaviour
        lockProtocol: settings.lock_protocol === true,
      });}

      // P2619: live command pacing from settings
      if (typeof this._client.setCommandGap === 'function') {
        this._client.setCommandGap(resolveCommandGapMs(settings));
      }
      // P3080: reset_dpids (localtuya idea) - opt-in key, absent = previous behaviour
      if (typeof this._client.setResetDpids === 'function') {
        const { readOpt } = require('./LocalTuyaOptions');
        this._client.setResetDpids(readOpt(this, 'reset_dpids'));
      }
      // P2642: fire-and-forget from settings
      if (typeof this._client.setFireAndForget === 'function') {
        this._client.setFireAndForget(resolveFireAndForget(settings));
      }
      // P2641: stale-data watchdog - 60s UPDATEDPS poll -> max(90s, 3xpoll)
      if (typeof this._client.setDataTimeout === 'function') {
        const pollSec = Number(settings.polling_interval);
        const pollMs = Number.isFinite(pollSec) && pollSec >= 0
          ? Math.floor(pollSec) * 1000
          : 60000;
        this._client.setDataTimeout(pollMs);
      }

      this._client.on('connected', () => this._onConnected());
      this._client.on('disconnected', () => this._onDisconnected());
      this._client.on('error', (err) => this._onError(err));
      this._client.on('dp-update', (dps) => this._onData({ dps }));
      // v9.0.405: WiFi devices count for availability too (they never pass
      // through TuyaZigbeeDevice.handleFrame) - any local event marks them seen.
      const _markSeen = () => {
        try {
          const availMgr = this.homey.app && this.homey.app.availabilityManager;
          if (availMgr) {
            const devId = (typeof this.getData === 'function' && this.getData() && this.getData().id) || this.id;
            if (devId) { availMgr.markSeen(devId); }
          }
        } catch (_e) { /* non-critical */ }
      };
      this._client.on('dp-update', _markSeen);
      this._client.on('connected', _markSeen);
      this._client.on('heartbeat', _markSeen);
      this._client.on('auth-error', (err) => {
        if (this._allowsCloudKeyRecovery()) {
          this.setWarning(localMsg(this, 'local_auth_cloud_recovery', 'Authentication failed: Local key might have changed. Attempting opted-in cloud recovery...'));
          this._attemptLocalKeyRecovery();
          return;
        }
        this.setWarning(localMsg(this, 'local_auth_local_first', 'Authentication failed: Local key might have changed. Local-first mode keeps cloud fallback disabled; update the key from Repair.'));
      });

      // v9.0.40: Connection state tracking for offline mode
      this._client.on('connection-state', (state) => {
        if (this._destroyed) {return;}
        if (state === 'disconnected') {
          this._lastKnownDps = { ...this._client.lastDps };
          this.log(`[OFFLINE] Device offline. Cached ${Object.keys(this._lastKnownDps).length} DP values.`);
        } else if (state === 'connected' && this._lastKnownDps) {
          this.log('[OFFLINE] Device back online. Resuming normal operation.');
          this._lastKnownDps = null;
        }
      });

      // v9.1.0: LAN connection window exhausted -> local-first fallback decision
      this._client.on('connection-timeout', () => this._onConnectionTimeout());

      // v7.5.0: Dynamic IP self-healing cache
      this._client.on('ip-resolved', (resolvedIp) => {
        const settings = this.getSettings();
        const newSettings = {};
        if (settings.ip !== undefined && settings.ip !== resolvedIp) {newSettings.ip = resolvedIp;}
        if (settings.device_ip !== undefined && settings.device_ip !== resolvedIp) {newSettings.device_ip = resolvedIp;}
        if (settings.ip_address !== undefined && settings.ip_address !== resolvedIp) {newSettings.ip_address = resolvedIp;}

        if (Object.keys(newSettings).length > 0) {
          this.log(`[TUYA-TCP] Dynamic IP change detected, storing resolved IP ${resolvedIp} in settings`);
          this.setSettings(newSettings).catch(err => this.error(err));
        }
      });

      // v7.5.0: Dynamic Protocol Version self-healing cache
      this._client.on('version-resolved', (resolvedVersion) => {
        const settings = this.getSettings();
        if (settings.protocol_version !== undefined && settings.protocol_version !== resolvedVersion) {
          this.log(`[TUYA-TCP] Auto-detected protocol version v${resolvedVersion}, storing in settings`);
          this.setSettings({ protocol_version: resolvedVersion }).catch(err => this.error(err));
        }
      });

      // P3080: passive start (localtuya idea) - opt-in: wait for the device's own UDP broadcast
      if (this._armPassiveStart(deviceId)) {return;}
      await this._client.connect();
    } catch (err) {
      this.error('TuyaLocalClient create failed:', err.message);
      await this.setUnavailable(localMsg(this, 'local_client', 'Local connection error: __reason__', { reason: err.message }));
    }
  }

  _onConnected() {
    this._recordConnEvent('connected');
    if (this._destroyed) {return;} // v9.0.40: Guard
    this.log('Connected');
    this._connected = true;
    this._p3384ConnectedAt = Date.now();
    if (this._client && typeof this._client.queryAll === 'function') {
      this._client.queryAll().catch((e) => this.log('[P3384] DP_QUERY on connect skipped:', e && e.message));
    }
    // P2619: cancel offline grace - device came back before window expired
    this._clearOfflineGraceTimers();
    this.setAvailable().catch(err => this.error(err));
    this.unsetWarning();

    // P3080: restore_on_reconnect (localtuya idea) - opt-in, reconnects only
    this._maybeRestoreOnReconnect();
    // P3080: manual_dps (localtuya idea) - opt-in DP ids asked for once per connection
    this._scheduleManualDps();

    // v9.0.40: Periodic UPDATEDPS command to force WiFi devices to refresh data points
    // Prevents stale data when device doesn't proactively report changes
    this._startUpdatedpsPolling();

    // Background DP detection for firmwares that stay silent until asked for
    // explicit DP ids. Runs once per session, only when nothing arrived.
    this._scheduleDpDetection();
  }

  /**
   * P3080: when the opt-in key `restore_on_reconnect` is on, re-send the mapped DP values cached at
   * disconnect (`_lastKnownDps` is still set here: 'connected' fires before 'connection-state').
   * First connect has no snapshot, so nothing happens. One timer, one setDPs, 60 s cooldown.
   */
  _maybeRestoreOnReconnect() {
    const snap = this._lastKnownDps;
    if (!snap || this._restoreTimer || this._destroyed) {return;}
    const O = require('./LocalTuyaOptions');
    if (!O.isOptOn(O.readOpt(this, 'restore_on_reconnect'))) {return;}
    const now = Date.now();
    if (this._restoreLastAt && now - this._restoreLastAt < O.RESTORE_COOLDOWN_MS) {return;}
    let payload = O.pickRestoreDps(snap, this.capabilityMap);
    try {
      const { filterRestoreDps } = require('./FeederInitGuard');
      payload = filterRestoreDps(payload, { driverId: this.driver && this.driver.id });
    } catch (_e) { /* keep payload */ }
    if (!Object.keys(payload).length) {return;}
    this._restoreLastAt = now;
    this._restoreTimer = safeSetTimeout(this, async () => {
      this._restoreTimer = null;
      if (this._destroyed || !this._client || !this._connected) {return;}
      try {
        await this._client.setDPs(payload);
        this.log(`[TUYA-TCP] restore_on_reconnect: re-sent DPs ${Object.keys(payload).join(',')}`);
      } catch (e) {
        this.log('[TUYA-TCP] restore_on_reconnect failed:', e && e.message);
      }
    }, O.RESTORE_DELAY_MS);
  }

  /** P3080: opt-in `manual_dps` key ("18,19,20"): DPs that never show up in status are asked for explicitly. */
  _scheduleManualDps() {
    if (this._manualDpsTimer || this._destroyed || !this._client) {return;}
    const O = require('./LocalTuyaOptions');
    const ids = O.parseDpList(O.readOpt(this, 'manual_dps'));
    if (!ids.length || typeof this._client.requestDps !== 'function') {return;}
    this._manualDpsTimer = safeSetTimeout(this, async () => {
      this._manualDpsTimer = null;
      if (this._destroyed || !this._client || !this._connected) {return;}
      const ok = await this._client.requestDps(ids);
      if (ok) {this.log(`[TUYA-TCP] manual_dps asked: ${ids.join(',')}`);}
    }, O.MANUAL_DPS_DELAY_MS);
  }

  /**
   * P3080: opt-in `passive_start` key. Battery/sleepy WiFi devices refuse TCP until they wake and
   * broadcast; connecting at boot only burns retries. Returns true when the connect is deferred to the
   * first UDP advertisement of this device id (or to a 10 min fallback). Already advertised, no discovery
   * or no id -> false, so the caller connects as before. One listener + one timer, both removed on teardown.
   */
  _armPassiveStart(deviceId) {
    const O = require('./LocalTuyaOptions');
    if (!deviceId || !O.isOptOn(O.readOpt(this, 'passive_start'))) {return false;}
    const disc = this.safeApp?._tuyaUDPDiscovery;
    if (!disc || typeof disc.on !== 'function' || disc.getDevice?.(deviceId)) {return false;}
    this._disarmPassiveStart();
    const client = this._client;
    const go = (why) => {
      this._disarmPassiveStart();
      if (this._destroyed || !client || this._client !== client) {return;}
      this.log(`[TUYA-TCP] passive_start: connecting (${why})`);
      client.connect().catch((e) => this.error('passive_start connect failed:', e && e.message));
    };
    const onAdv = (info) => {
      if (info && (info.gwId === deviceId || info.deviceId === deviceId)) {go('broadcast');}
    };
    disc.on('device-advertising', onAdv);
    this._passiveStart = {
      disc, onAdv, timer: safeSetTimeout(this, () => go('fallback'), O.PASSIVE_FALLBACK_MS),
    };
    this.log('[TUYA-TCP] passive_start: waiting for the device broadcast');
    return true;
  }

  _disarmPassiveStart() {
    const p = this._passiveStart;
    if (!p) {return;}
    this._passiveStart = null;
    try { p.disc.removeListener('device-advertising', p.onAdv); } catch (_e) { /* soft */ }
    if (p.timer) {safeClearTimeout(this, p.timer);}
  }

  _scheduleDpDetection(delayMs = 20000) {
    if (this._dpDetectionDone || this._dpDetectionTimer || this._destroyed) {return;}
    this._dpDetectionTimer = safeSetTimeout(this, async () => {
      this._dpDetectionTimer = null;
      if (this._destroyed || this._dpDetectionDone || !this._client) {return;}
      this._dpDetectionDone = true;
      try {
        const known = this._client.lastDps || {};
        if (Object.keys(known).length > 0) {return;}
        if (typeof this._client.detectAvailableDps !== 'function') {return;}
        const found = await this._client.detectAvailableDps();
        const ids = Object.keys(found || {});
        if (!ids.length || this._destroyed) {return;}
        const dps = {};
        for (const id of ids) {dps[id] = found[id].value;}
        await this.setStoreValue('detected_dps', ids).catch(() => {});
        await this._onData({ dps });
      } catch (e) {
        this.log('[DP-DETECT] skipped:', e && e.message);
      }
    }, delayMs);
    if (this._dpDetectionTimer && typeof this._dpDetectionTimer.unref === 'function') {this._dpDetectionTimer.unref();}
  }

  /**
   * v9.0.40: Start periodic UPDATEDPS polling for WiFi devices
   * Sends an empty set command to trigger the device to report all current DP values
   */
  _startUpdatedpsPolling() {
    this._stopUpdatedpsPolling();
    const intervalMs = 60000; // Every 60 seconds
    this._updatedpsInterval = safeSetInterval(this, async () => {
      if (this._destroyed || !this._connected || !this._client) {return;}
      try {
        // Send UPDATEDPS command (empty dps object forces device to refresh all DPs)
        await this._client.refresh();
      } catch (err) {
        // Non-critical - just log and continue
        if (!this._destroyed) {
          this.log('[UPDATEDPS] Refresh failed (non-critical):', err.message);
        }
      }
    }, intervalMs);
  }

  /**
   * v9.0.40: Stop UPDATEDPS polling
   */
  _stopUpdatedpsPolling() {
    if (this._updatedpsInterval) {
      safeClearInterval(this, this._updatedpsInterval);
      this._updatedpsInterval = null;
    }
  }

  _onDisconnected() {
    this._recordConnEvent('disconnected');
    if (this._destroyed) {return;} // v9.0.40: Guard
    this.log('Disconnected - entering offline mode');
    this._connected = false;
    // v9.0.40: Don't mark unavailable immediately - let client retry with backoff
    this.setWarning(localMsg(this, 'local_reconnecting', 'Device disconnected. Reconnecting automatically...'));

    // P2619: delay unavailable + optional disconnect flow (com.tuyalocal offline grace)
    // Contre quoi: pet feeder / dehumidifier brief TCP drops -> spurious offline notifications
    const graceMs = resolveOfflineGraceMs(this.getSettings?.() || {});
    this._clearOfflineGraceTimers();
    // 2026-10-10: opt-in battery sleep window - a disconnect inside the window is a sleep, not an outage.
    const sleepLeft = this._sleepWindowLeftMs();
    if (sleepLeft > 0) {
      this.setWarning?.('Sleeping between reports (battery). Waiting for next wake-up.')?.catch?.(() => {});
      this._unavailableGraceTimer = safeSetTimeout(this, () => {
        this._unavailableGraceTimer = null;
        if (this._destroyed || this._connected) {return;}
        this.setUnavailable(localMsg(this, 'battery_sleep_silent', 'No report within the battery sleep window')).catch(() => {});
      }, sleepLeft + Math.max(5000, graceMs));
      return;
    }
    // Short floor (5s) even when grace=0 for tile flash; grace covers flow/unavailable
    const unavailableMs = Math.max(5000, graceMs);
    this._unavailableGraceTimer = safeSetTimeout(this, () => {
      this._unavailableGraceTimer = null;
      if (this._destroyed || this._connected) {return;}
      this.setUnavailable(localMsg(this, 'disconnected', 'Device disconnected')).catch(() => {});
    }, unavailableMs);
    this._offlineGraceTimer = safeSetTimeout(this, () => {
      this._offlineGraceTimer = null;
      if (this._destroyed || this._connected) {return;}
      // Best-effort: drivers that declare *_device_disconnected get a late fire
      const driverId = this.driver?.id || this.driver?.manifest?.id;
      if (driverId) {
        this.triggerFlowCard(`${driverId}_device_disconnected`).catch(() => {});
      }
    }, graceMs);
  }

  _clearOfflineGraceTimers() {
    if (this._offlineGraceTimer) {
      safeClearTimeout(this, this._offlineGraceTimer);
      this._offlineGraceTimer = null;
    }
    if (this._unavailableGraceTimer) {
      safeClearTimeout(this, this._unavailableGraceTimer);
      this._unavailableGraceTimer = null;
    }
  }

  _onError(err) {
    this._recordConnEvent('error', { message: err && err.message });
    if (this._destroyed) {return;} // v9.0.40: Guard
    const msg = err.message || '';
    this.error('Device error:', msg);
    if (msg.includes('find()') || msg.includes('timeout')) {
      this.setWarning(localMsg(this, 'discovery_timeout', 'Discovery timeout: Please assign a Static IP in settings if your router blocks UDP broadcasts.'));
    }
  }

  /**
   * v9.1.0: True when app-level Tuya cloud credentials are configured.
   */
  _hasCloudCredentials() {
    try {
      return Boolean(
        this.homey.settings.get('tuya_cloud_access_id') &&
        this.homey.settings.get('tuya_cloud_access_secret')
      );
    } catch (_e) {
      return false;
    }
  }

  /**
   * v9.1.0: LAN connection window exhausted (device unreachable locally).
   * Local-first fallback: log the decision verbosely, optionally take a
   * cloud status snapshot (policy opt-in only), then schedule a LAN retry.
   */
  async _onConnectionTimeout() {
    if (this._destroyed) {return;}
    const cloudHealth = (() => {
      try { return require('../wifi/CloudHealthState').getCloudHealthSnapshot(); }
      catch (_) { return {}; }
    })();
    const action = resolveLanFailureAction({
      policy: this.getWiFiConnectionPolicy(),
      hasCloudCredentials: this._hasCloudCredentials(),
      cloudRateLimited: cloudHealth.cloudRateLimited === true,
      cloudUnhealthy: cloudHealth.cloudUnhealthy === true,
    });
    this.log(`[LOCAL-FIRST] Fallback decision: ${action.action.toUpperCase()} - ${action.reason}`);

    if (action.action === 'cloud_status') {
      await this._cloudStatusFallback();
    }

    if (this._sleepWindowLeftMs() > 0) {
      this.log('[WIFI-SLEEP] Unreachable inside the battery sleep window - staying available');
    } else {
      await this.setUnavailable(localMsg(this, 'local_unreachable_retry', 'Device unreachable on local network. Retrying automatically...')).catch(() => {});
    }
    this._scheduleLocalRetry();
  }

  /**
   * v9.1.0: One-shot cloud status snapshot for diagnostics when LAN is down.
   * Control stays local; the snapshot is logged, never applied blindly.
   * Rate-limited to 1 call per 10 minutes.
   */
  async _cloudStatusFallback() {
    if (this._destroyed) {return;}
    if (this._lastCloudStatusAt && Date.now() - this._lastCloudStatusAt < 600000) {
      this.log('[LOCAL-FIRST] Cloud status snapshot skipped (rate-limited, 10min cooldown).');
      return;
    }
    this._lastCloudStatusAt = Date.now();
    try {
      const TuyaCloudAPI = require('./TuyaCloudAPI');
      const api = new TuyaCloudAPI({
        accessId: this.homey.settings.get('tuya_cloud_access_id'),
        accessKey: this.homey.settings.get('tuya_cloud_access_secret'),
        region: this.homey.settings.get('tuya_cloud_region') || 'eu',
        log: this.log.bind(this),
      });
      const deviceId = this.getSettings().device_id;
      const res = await api.getDeviceStatus(deviceId);
      if (this._destroyed) {return;}
      if (res && res.success) {
        this.log('[LOCAL-FIRST] Cloud status snapshot (diagnostic only):', JSON.stringify(res.result).slice(0, 500));
        this.setWarning(localMsg(this, 'local_unreachable_cloud_ok', 'Device unreachable locally. Cloud reachable: check device power/network. LAN retry in progress...'));
      } else {
        try {
          const { looksLikeCloudRateLimit, markCloudRateLimited } = require('../wifi/CloudHealthState');
          if (looksLikeCloudRateLimit(res)) {
            markCloudRateLimited({ reason: `cloud_status_${  String(res && res.code)}` });
            this.log('[LOCAL-FIRST] Cloud rate-limited during status snapshot - preferring LAN retries.');
          }
        } catch (_) { /* optional */ }
        this.log('[LOCAL-FIRST] Cloud status snapshot failed:', JSON.stringify(res).slice(0, 200));
      }
    } catch (err) {
      if (!this._destroyed) {
        try {
          const { looksLikeCloudRateLimit, markCloudRateLimited } = require('../wifi/CloudHealthState');
          if (looksLikeCloudRateLimit(err)) {
            markCloudRateLimited({ reason: err.message || 'cloud_status_error' });
          }
        } catch (_) { /* optional */ }
        this.error('[LOCAL-FIRST] Cloud status snapshot error:', err.message || err);
      }
    }
  }

  /**
   * v9.1.0: Retry the LAN connection after a cooldown once the client's
   * total connection window is exhausted (client stops retrying by design).
   */
  _scheduleLocalRetry() {
    if (this._destroyed || this._localRetryTimer) {return;}
    const delayMs = 5 * 60 * 1000;
    this.log(`[LOCAL-FIRST] LAN retry scheduled in ${delayMs / 60000}min.`);
    this._localRetryTimer = safeSetTimeout(this, async () => {
      this._localRetryTimer = null;
      if (this._destroyed || this._connected || !this._client) {return;}
      this.log('[LOCAL-FIRST] Retrying LAN connection after cooldown...');
      try {
        await this._client.connect();
      } catch (err) {
        if (!this._destroyed) {
          this.error('[LOCAL-FIRST] LAN retry failed:', err.message || err);
        }
      }
    }, delayMs);
  }

  /** ms left in the opt-in battery sleep window since the last real report (0 = off / expired / mains). */
  _sleepWindowLeftMs(now = Date.now()) {
    if (this.mainsPowered === true) {return 0;}
    const windowMs = resolveSleepWindowMs(this.getSettings?.() || {});
    if (!windowMs) {return 0;}
    let last = this._lastReportAt || 0;
    if (!last) { try { last = Number(this.getStoreValue?.('wifi_last_report_at')) || 0; } catch (_e) { last = 0; } }
    if (!last) {return 0;}
    return Math.max(0, last + windowMs - now);
  }

  async _onData(data) {
    if (this._destroyed) {return;} // v9.0.40: Guard against post-destroy data
    if (!data || !data.dps) {return;}
    this._lastReportAt = Date.now();
    if (!this._lastReportPersistAt || this._lastReportAt - this._lastReportPersistAt > 60000) {
      this._lastReportPersistAt = this._lastReportAt; // throttled: at most one store write per minute
      try { this.setStoreValue?.('wifi_last_report_at', this._lastReportAt)?.catch?.(() => {}); } catch (_e) { /* non-critical */ }
    }
    this.log('DPs:', JSON.stringify(data.dps));
    this._applyP3384DpLessons(data.dps);

    // v9.0.40: Cache DP values for offline fallback
    if (this._dpCache) {
      this._dpCache.updateFromDps(data.dps);
    }

    // P2931: unknown product (no category, no catalog hit) - generic auto-mapper, once,
    // high confidence only and only for capabilities the device already has.
    if (!this._genericMapped) {
      this._genericMapped = true;
      try {
        const before = JSON.stringify(Object.keys(this.dpMappings || {}));
        const { enrichWiFiDpMappings } = require('./WiFiDPRegistry');
        const guard = {};
        for (const [k, v] of Object.entries(data.dps)) {guard[k] = v;}
        const added = enrichWiFiDpMappings(this, { observedDps: guard, onlyExistingCapabilities: true });
        if (added > 0 || JSON.stringify(Object.keys(this.dpMappings || {})) !== before) {CapabilityMapCache.invalidate(this);}
      } catch (_e) { /* optional */ }
    }

    // T15811 soft-learn: multisock countdown / extras (DP7/9/17...) - store, never invent caps
    try {
      this._softLearnWifiDps(data.dps);
      this._checkLocalInsights(data.dps);
      this._recordConnEvent('dps', { ids: Object.keys(data.dps).slice(0, 20) });
      this._trackAcks(data.dps);
      this._maybeExposeSubSockets(data.dps);
    } catch (_) { /* soft */ }

    try {
      await this._processDPUpdate(data.dps);
    } catch (err) {
      this.error('[TUYA-TCP] Raw DP hook failed:', err.message || err);
    }

    for (const cap of [...this.capabilityMap, ...this._extraCapMap || []]) {
      if (data.dps[cap.dp] !== undefined) {
        const value = cap.fromDevice ? cap.fromDevice(data.dps[cap.dp]) : data.dps[cap.dp];
        // P2952: a transform may return undefined to mean "not for this tile" (skip, keep last value).
        if (value === undefined) {continue;}
        if (cap.capability === 'measure_battery' && (value === null || value === undefined)) {
          this.log(`[WIFI-BATTERY] Ignored invalid DP${cap.dp} battery value: ${data.dps[cap.dp]}`);
          continue;
        }
        await this._setLocalCapabilityValue(cap.capability, value).catch(err => this.error(err));
        if (cap.capability === 'measure_battery') {
          await this.setStoreValue?.('last_battery_percentage', Math.round(Number(value))).catch(() => {});
          await this.setStoreValue?.('last_battery_time', Date.now()).catch(() => {});
          await this.setStoreValue?.('last_battery_source', `wifi-dp-${cap.dp}`).catch(() => {});
          await this.setStoreValue?.('last_battery_estimated', false).catch(() => {});
        }
      }
    }

    // P3372: decode a Tuya fault bitmap into alarm_* (after the capability loop, so it wins)
    await this._applyFaultBitmap(data.dps).catch(() => {});

    // Global trigger for tuya_dp_received on WiFi devices (supports exotic DPs in flows)
    for (const [dpStr, rawVal] of Object.entries(data.dps)) {
      const dpNum = parseInt(dpStr, 10);
      try {
        const app = this.safeApp;
        if (app?.universalFlowLoader?.triggerDPReceived) {
          app.universalFlowLoader.triggerDPReceived(this, dpNum, rawVal).catch(() => {});
        } else {
          const card = this.homey?.flow?.getDeviceTriggerCard?.('tuya_dp_received');
          if (card) {
            card.trigger(this, { dp: dpNum, value: String(rawVal) }, { dp: dpNum, value: rawVal }).catch(() => {});
          }
        }
      } catch (_) { /* non-fatal flow trigger */ }
    }
  }

  /**
   * T15811 / P2485 - soft-learn unknown LAN DPs (countdown etc.) without inventing Homey caps.
   * Forum: NEW DATA ATTRIBUTE dps 9 / 17 on Neo Coolcam multisock.
   */
  _softLearnWifiDps(dps) {
    if (!dps || typeof dps !== 'object') {return;}
    const known = new Set((this.capabilityMap || []).map((c) => String(c.dp)));
    const learned = this._wifiSoftLearnedDps || (this._wifiSoftLearnedDps = {});
    for (const [k, v] of Object.entries(dps)) {
      if (known.has(String(k))) {continue;}
      learned[k] = { value: v, at: Date.now() };
      // Heuristic: small ints on 7/8/9/10/17 often countdown / extras
      const id = Number(k);
      if ([7, 8, 9, 10, 17].includes(id) && Number.isFinite(Number(v))) {
        this.log(`[WIFI-SOFT] T15811 soft-learn DP${id}=${v} (countdown/extra - stored, no invent cap)`);
      }
    }
    try {
      this.setStoreValue?.('wifi_soft_learned_dps', learned).catch(() => {});
    } catch (_) { /* ignore */ }
  }

  /**
   * P2951 (forum 154077 #526/#527, Stijn_Van_Heeswijk): log once when the dps look like a
   * multi-socket strip or a cover paired on another driver. Advisory only, never throws.
   */
  _checkLocalInsights(dps) {
    try {
      if (this._localInsightsLogged) {return;}
      const { mismatchHint } = require('./LocalDeviceInsights');
      const driverId = this.driver && this.driver.id;
      const last = this._client ? this._client.lastDps : null;
      const merged = { ...last || {}, ...dps };
      const hint = mismatchHint(driverId, merged);
      if (!hint) {return;}
      this._localInsightsLogged = true;
      this.log(`[INSIGHT] dps suggest driver ${hint.suggested} (paired as ${hint.current})`);
      if (typeof this.setStoreValue === 'function') {this.setStoreValue('local_insight', hint).catch(() => {});}
    } catch (_e) { /* advisory only */ }
  }

  /** P2953 (forum 154077 #520, Andi): bounded connection-start recording for support bundles. */
  _recordConnEvent(event, detail) {
    try {
      if (!this._connRecorder) {
        const { ConnectionStartRecorder } = require('./WifiLanLessons');
        this._connRecorder = new ConnectionStartRecorder(50);
      }
      this._connRecorder.record(event, detail);
    } catch (_e) { /* advisory only */ }
  }

  /** P2951 (forum 154077 #528, Andi): shareable support bundle with secrets removed. */
  getSupportBundle() {
    const { buildSupportBundle, analyse } = require('./LocalDeviceInsights');
    const dps = this._client ? this._client.lastDps || {} : {};
    const store = typeof this.getStore === 'function' ? this.getStore() || {} : {};
    const settings = typeof this.getSettings === 'function' ? this.getSettings() || {} : {};
    return buildSupportBundle({
      appVersion: this.homey && this.homey.manifest && this.homey.manifest.version,
      device: { driver: this.driver && this.driver.id, ...store },
      settings, dps, inference: analyse(dps),
      log: this._connRecorder ? this._connRecorder.toJSON().map((e) => JSON.stringify(e)) : [],
    });
  }

  async _processDPUpdate(_dps) {
    // Optional subclass hook for generic/raw DP drivers.
  }

  /** P3384: packed setpoint opt-in, additive target_temperature, timer-as-mode skip. */
  _applyP3384DpLessons(dps) {
    if (!dps || typeof dps !== 'object') {return;}
    try {
      const settings = (typeof this.getSettings === 'function' ? this.getSettings() : null) || {};
      const packedDp = Number(settings.packed_setpoint_dp);
      const packedField = Number(settings.packed_setpoint_field);
      if (Number.isInteger(packedDp) && packedDp > 0 && Number.isInteger(packedField) && packedField > 0 && dps[packedDp] != null) {
        const PackedStructDP = require('./PackedStructDP');
        this._packedStructStore = PackedStructDP.rememberReport(this._packedStructStore, packedDp, dps[packedDp]);
        const decoded = this._packedStructStore[String(packedDp)];
        const fieldVal = PackedStructDP.getField(decoded, packedField);
        if (fieldVal != null) {
          const { scaleTemperature } = require('../utils/TemperatureDivisorGuard');
          const scaled = scaleTemperature(fieldVal, { capability: 'target_temperature' });
          if (scaled.value != null && typeof this.safeSetCapabilityValue === 'function') {
            if (typeof this.hasCapability === 'function' && !this.hasCapability('target_temperature') && typeof this.addCapability === 'function') {
              this.addCapability('target_temperature').catch(() => {});
            }
            this.safeSetCapabilityValue('target_temperature', scaled.value).catch(() => {});
          }
        }
      }
    } catch (_e) { /* advisory */ }
    try {
      const { ensureSetpointCapability, isSetpointDp } = require('../utils/OnoffAndSetpointGuard');
      for (const dp of Object.keys(dps)) {
        if (!isSetpointDp(dp)) {continue;}
        ensureSetpointCapability(this, dp, {
          onAdded: async (device) => {
            device.registerCapabilityListener('target_temperature', async (value) => {
              await device._setDP(dp, value, { capability: 'target_temperature', userAction: true });
            });
          },
        }).catch(() => {});
      }
    } catch (_e) { /* advisory */ }
    try {
      const { isTimerLikeValue, shouldBindAsMode } = require('./TimerAsModeGuard');
      if (!this._timerModeWarned) {
        const values = Object.values(dps);
        if (values.some((v) => isTimerLikeValue(v)) && !shouldBindAsMode(values)) {
          this._timerModeWarned = true;
          this.log('[P3384] timer-like DP values seen; will not bind them as a mode');
        }
      }
    } catch (_e) { /* advisory */ }
  }

  _fromDeviceValue(capability, dp, cfg, rawValue) {
    if (capability === 'measure_battery') {
      return this._normalizeLocalBatteryValue(dp, rawValue, cfg);
    }

    if (cfg.transform) {rawValue = cfg.transform(rawValue);}
    else if (cfg.smartDivisor === true) {
      rawValue = smartParse(rawValue, dp, {
        manufacturerName: this.getSetting?.('zb_manufacturer_name') || '',
        capability: cfg.capability,
        deviceId: this.getData?.()?.id || '',
        protocol: 'wifi',
      });
    } else if (cfg.divisor) {rawValue = rawValue / cfg.divisor;}
    else if (cfg.multiplier) {rawValue = rawValue * cfg.multiplier;}
    return this._applyTempDivisorGuard(capability || cfg.capability, rawValue);
  }

  _applyTempDivisorGuard(capability, value) {
    const capName = capability;
    if (typeof capName !== 'string' || !(capName === 'measure_temperature' || capName.startsWith('measure_temperature.') || capName === 'target_temperature' || capName.startsWith('target_temperature.'))) {
      return value;
    }
    try {
      const { scaleTemperature, recordSample, learnedDivisor } = require('../utils/TemperatureDivisorGuard');
      this._tempDivisorStore = this._tempDivisorStore || {};
      const learned = learnedDivisor(this._tempDivisorStore, capName);
      const scaled = scaleTemperature(value, { capability: capName, learned });
      if (scaled.value != null) {
        this._tempDivisorStore = recordSample(this._tempDivisorStore, capName, scaled);
        return scaled.value;
      }
    } catch (_e) { /* keep unscaled */ }
    return value;
  }

  _normalizeLocalBatteryValue(dp, rawValue, cfg = {}) {
    if (!UnifiedBatteryHandler) {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > 200 || numeric === 255 || numeric === 0xFFFF) {
        return null;
      }
      return numeric > 100 ? Math.round(numeric / 2) : Math.round(numeric);
    }

    const transformed = cfg.transform ? cfg.transform(rawValue) : rawValue;
    const settings = this.getSettings?.() || {};
    const store = this.getStore?.() || {};
    const data = this.getData?.() || {};
    const manufacturer = cfg.manufacturerName ||
      settings.zb_manufacturer_name ||
      settings.manufacturerName ||
      store.manufacturerName ||
      data.manufacturerName ||
      '';
    const modelId = cfg.modelId ||
      settings.zb_model_id ||
      settings.modelId ||
      store.modelId ||
      data.modelId ||
      '';
    const lookedUpProfile = UnifiedBatteryHandler.lookupBatteryProfile?.(manufacturer, modelId);
    const hasExplicitProfile = Boolean(
      cfg.batteryProfile ||
      lookedUpProfile ||
      cfg.batteryAlgorithm ||
      cfg.algorithm
    );
    const profile = hasExplicitProfile
      ? cfg.batteryProfile || lookedUpProfile || {
        dpId: Number(dp),
        algorithm: cfg.batteryAlgorithm || cfg.algorithm || 'direct',
        chemistry: cfg.batteryType || cfg.chemistry || 'CR2032',
      }
      : null;

    const normalized = UnifiedBatteryHandler.normalizeTuyaBatteryValue(Number(dp), transformed, {
      profile,
      profileMatch: hasExplicitProfile,
      batteryType: cfg.batteryType || profile?.chemistry || 'CR2032',
      lastValue: this.getCapabilityValue?.('measure_battery'),
      temperature: this.getCapabilityValue?.('measure_temperature') || settings.temperature,
      stateMode: cfg.stateMode,
    });

    if (normalized !== null) {return normalized;}

    const raw = UnifiedBatteryHandler.coerceNumericValue(transformed);
    const voltage = UnifiedBatteryHandler.normalizeVoltage(transformed);
    if (Number.isFinite(raw) && raw >= 800 && voltage !== null) {
      return UnifiedBatteryHandler.calculateFromVoltage(voltage, cfg.batteryType || profile?.chemistry || 'CR2032');
    }

    return null;
  }

  /**
   * P3372 (forum 146735 #509): fault bitmap DP from the cloud table at pairing
   * (store cloud_fault_dp / cloud_fault_labels) -> alarm_water (tank full, when present)
   * and alarm_problem (other faults, added once). Homey's alarm cards trigger on change.
   */
  async _applyFaultBitmap(dps) {
    let dp = null; let labels = [];
    try { dp = this.getStoreValue?.('cloud_fault_dp'); labels = this.getStoreValue?.('cloud_fault_labels') || []; } catch (_e) { return; }
    if (!dp || !dps || dps[String(dp)] === undefined) {return;}
    const FBD = require('../tuya/FaultBitmapAlarms');
    const a = FBD.toAlarms(FBD.decode(dps[String(dp)], labels));
    const key = a.active.join(',');
    if (key !== this._lastFaultKey) {
      this._lastFaultKey = key;
      this.log(`[WIFI-FAULT] DP${dp} -> ${key || 'none'}`);
      this.setStoreValue?.('last_fault_labels', a.active)?.catch?.(() => {});
    }
    if (this.hasCapability?.('alarm_water')) {await this._setLocalCapabilityValue('alarm_water', a.alarm_water).catch(() => {});}
    if (a.alarm_problem && !this.hasCapability?.('alarm_problem') && typeof this.addCapability === 'function') {
      await this.addCapability('alarm_problem').catch(() => {});
    }
    if (this.hasCapability?.('alarm_problem')) {await this._setLocalCapabilityValue('alarm_problem', a.alarm_problem).catch(() => {});}
  }

  async _setLocalCapabilityValue(capability, value) {
    if (typeof this.safeSetCapabilityValue === 'function') {
      return this.safeSetCapabilityValue(capability, value);
    }
    return this.setCapabilityValue(capability, value);
  }

  async _setDP(dp, value, opts) {
    if (!this._client) {
      throw new Error('Device client not initialized');
    }
    // v9.0.40: Let TuyaLocalClient handle offline queuing
    const dpId = isNaN(dp) ? dp : parseInt(dp, 10);
    try {
      const { shouldBlockWrite } = require('./FeederInitGuard');
      if (shouldBlockWrite(dpId, {
        driverId: this.driver && this.driver.id,
        capability: opts && opts.capability,
        userAction: !!(opts && opts.userAction),
        connectedAt: this._p3384ConnectedAt,
      })) {
        this.log(`[P3384] blocked feed DP ${dpId} during post-connect window`);
        return false;
      }
    } catch (_e) { /* never block a non-feeder if the guard fails */ }
    await this._client.setDP(dpId, value);
    this._noteSent(dpId);
  }

  /** P2954 (forum 154077 #483, Andi): count writes the device never echoes; log one diagnosis. */
  _noteSent(dp) {
    try {
      if (!this._ackTracker) {
        const { CommandAckTracker } = require('./WifiDriverWiring');
        this._ackTracker = new CommandAckTracker();
      }
      this._ackTracker.sentDp(dp);
    } catch (_e) { /* advisory */ }
  }

  _trackAcks(dps) {
    try {
      const t = this._ackTracker;
      if (!t) {return;}
      t.received(dps);
      const store = typeof this.getStore === 'function' ? this.getStore() || {} : {};
      const diag = t.check({ deviceId: (this.getData && this.getData().id) || store.device_id || '', cid: store.cid || store.node_id || '', parentId: store.parent_id || store.gateway_id || '' });
      if (diag) {
        this.log(`[WIFI-DIAG] commands ignored: ${diag.reasons.join(', ')}`);
        if (typeof this.setStoreValue === 'function') {this.setStoreValue('ignored_commands_diag', diag).catch(() => {});}
      }
    } catch (_e) { /* advisory */ }
  }

  /**
   * P2954 (forum 154077 #526, Stijn_Van_Heeswijk): a strip paired as a plug gains extra
   * onoff.socketN capabilities when DP2..DP6 answer as booleans. DP1/onoff is untouched;
   * set store value sub_sockets_disabled=true to opt out.
   */
  _maybeExposeSubSockets(dps) {
    try {
      if (this._subSocketsDone || this._destroyed) {return;}
      if (typeof this.getStoreValue === 'function' && this.getStoreValue('sub_sockets_disabled') === true) {this._subSocketsDone = true; return;}
      const { subSocketCapabilities } = require('./WifiDriverWiring');
      const last = this._client ? this._client.lastDps : null;
      const caps = subSocketCapabilities(this.driver && this.driver.id, this.getData && this.getData().id, { ...last || {}, ...dps });
      if (!caps.length) {return;}
      this._subSocketsDone = true;
      this._extraCapMap = this._extraCapMap || [];
      for (const c of caps) {
        if (this._extraCapMap.some((e) => e.capability === c.capability)) {continue;}
        this._extraCapMap.push({ dp: c.dp, capability: c.capability, fromDevice: (v) => !!v });
        Promise.resolve()
          .then(() => { if (!this.hasCapability(c.capability)) {return this.addCapability(c.capability);} return null; })
          .then(() => this.setCapabilityOptions && this.setCapabilityOptions(c.capability, { title: { en: c.title } }))
          .then(() => this.registerCapabilityListener(c.capability, (v) => this._setDP(c.dp, !!v)))
          .catch((e) => this.log('[SUB-SOCKET] skipped', c.capability, e && e.message));
      }
      this.log(`[SUB-SOCKET] exposing ${caps.map((c) => c.capability).join(', ')}`);
    } catch (_e) { /* advisory */ }
  }

  async _setMultipleDPs(dpsObj) {
    if (!this._client) {
      throw new Error('Device client not initialized');
    }
    await this._client.setDPs(dpsObj);
  }

  async onSettings({ oldSettings, newSettings, changedKeys }) {
    let needsRecreation = false;
    for (const key of changedKeys) {
      if (['device_id', 'local_key', 'device_key'].includes(key)) {
        needsRecreation = true;
      }
      if (['ip', 'device_ip', 'ip_address'].includes(key)) {
        const val = newSettings[key];
        if (this._client && val !== this._client.ip) {
          needsRecreation = true;
        }
      }
      if (key === 'protocol_version') {
        const val = newSettings[key];
        if (this._client && val !== this._client.version) {
          needsRecreation = true;
        }
      }
      // P2619: live apply - no reconnect
      if (key === 'command_gap_ms' && this._client && typeof this._client.setCommandGap === 'function') {
        this._client.setCommandGap(resolveCommandGapMs(newSettings));
      }
      // P2642: live fire-and-forget
      if (key === 'fire_and_forget' && this._client && typeof this._client.setFireAndForget === 'function') {
        this._client.setFireAndForget(resolveFireAndForget(newSettings));
      }
      // P2641: live stale-data window (0 = push-only, disable watchdog)
      if (key === 'polling_interval' && this._client && typeof this._client.setDataTimeout === 'function') {
        const pollSec = Number(newSettings.polling_interval);
        const pollMs = Number.isFinite(pollSec) && pollSec >= 0
          ? Math.floor(pollSec) * 1000
          : 60000;
        this._client.setDataTimeout(pollMs);
      }
      // P3080: reset_dpids applies live (other localtuya options are read at the next connect)
      if (key === 'reset_dpids' && this._client && typeof this._client.setResetDpids === 'function') {
        this._client.setResetDpids(newSettings.reset_dpids);
      }
    }

    if (needsRecreation) {
      this.log('[TUYA-TCP] Setting change requires client recreation, restarting connection...');
      this._destroyDevice();
      await this._createDevice(this._pendingIpMirror(changedKeys, newSettings));
    }
    // WHY(P2525): keep store mirror in sync when user edits LAN keys (survive next reboot)
    try {
      const { persistLocalCredentials } = require('../wifi/LocalCredentialPersist');
      await persistLocalCredentials(this);
    } catch (_e) { /* soft */ }
  }


  /**
   * P3072: the user edited one IP key in Settings -> return settings where all IP keys agree,
   * and write the other keys once Homey has saved this change (setSettings is not allowed to
   * race the pending save, so it is deferred a little).
   */
  _pendingIpMirror(changedKeys, newSettings) {
    const ns = Object.assign({}, newSettings || {});
    const k = (changedKeys || []).find((x) => ['ip', 'device_ip', 'ip_address'].includes(x));
    if (!k) {return ns;}
    const mirrored = mirrorIpPatch(ns, { [k]: ns[k] == null ? '' : ns[k] });
    const others = {};
    for (const key of Object.keys(mirrored)) {
      if (key !== k && ['ip', 'device_ip', 'ip_address'].includes(key) && ns[key] !== mirrored[key]) {others[key] = mirrored[key];}
    }
    if (Object.keys(others).length) {
      const t = safeSetTimeout(this, () => {
        if (this._destroyed) {return;}
        super.setSettings(others).catch(() => {});
      }, 1500);
      if (t && typeof t.unref === 'function') {t.unref();}
    }
    return { ...ns, ...mirrored };
  }

  _destroyDevice() {
    this._stopUpdatedpsPolling(); // v9.0.40: Stop UPDATEDPS polling
    this._clearOfflineGraceTimers(); // P2619
    if (this._dpDetectionTimer) {
      safeClearTimeout(this, this._dpDetectionTimer);
      this._dpDetectionTimer = null;
    }
    this._disarmPassiveStart(); // P3080
    if (this._manualDpsTimer) { // P3080
      safeClearTimeout(this, this._manualDpsTimer);
      this._manualDpsTimer = null;
    }
    if (this._restoreTimer) { // P3080
      safeClearTimeout(this, this._restoreTimer);
      this._restoreTimer = null;
    }
    if (this._localRetryTimer) { // v9.1.0: Stop scheduled LAN retry
      safeClearTimeout(this, this._localRetryTimer);
      this._localRetryTimer = null;
    }
    if (this._client) {
      try {
        this._client.destroy();
      } catch (e) { /* ignore */ }
      this._client = null;
    }
    this._connected = false;
  }

  /**
   * Refresh local_key through the persisted Smart Life sharing session (tuya-device-sharing-sdk port).
   * Never logs the key or tokens. Returns true when a new key was applied.
   */
  /** Called by the driver repair flow after a cloud key refresh (key never logged). */
  async onLocalKeyRefreshed(newKey) {
    if (newKey && this._client) {this._client.updateKey(newKey);}
  }

  async _recoverKeyViaSharingSession() {
    const session = this.homey.settings.get('tuya_sharing_session');
    if (!session || !session.endpoint || !session.tokenInfo) {return false;}
    const deviceId = this.getSettings().device_id;
    if (!deviceId) {return false;}
    const TuyaSmartLifeAuth = require('./TuyaSmartLifeAuth');
    const auth = TuyaSmartLifeAuth.fromSharingSession(session, { log: this.log.bind(this) });
    auth.onSharingSessionUpdate = (sess) => { try { this.homey.settings.set('tuya_sharing_session', sess); } catch (_e) { /* soft */ } };
    const res = await auth.getDevicesWithLocalKeys();
    if (!res || !res.success) {
      this.log('[TUYA-TCP] Smart Life link could not list devices:', res && res.error);
      return false;
    }
    const found = (res.devices || []).find((d) => d.id === deviceId);
    if (!found || !found.local_key) {return false;}
    const current = this.getSettings().local_key;
    if (found.local_key === current) {return false;}
    const settings = { local_key: found.local_key };
    if (found.ip) {settings.ip_address = found.ip;}
    await this.setSettings(settings).catch((err) => this.error(err));
    if (this._client) {this._client.updateKey(found.local_key);}
    this.log('[TUYA-TCP] [OK] local_key refreshed via Smart Life link');
    this.setWarning(localMsg(this, 'local_key_recovered_link', 'Local key auto-recovered via Smart Life link. Reconnecting...')).catch(() => {});
    return true;
  }

  async _attemptLocalKeyRecovery() {
    if (!this._allowsCloudKeyRecovery()) {
      this.log('[TUYA-TCP] Cloud key recovery skipped by local-first policy.');
      return;
    }
    if (this._isRecoveringKey) {return;}
    // v9.0.40: Max 3 retry attempts, then cool down for 1 hour
    if (!this._keyRecoveryAttempts) {this._keyRecoveryAttempts = 0;}
    if (this._keyRecoveryAttempts >= 3) {
      if (!this._keyRecoveryCooldown || Date.now() - this._keyRecoveryCooldown < 3600000) {return;}
      this._keyRecoveryAttempts = 0; // Reset after cooldown
    }
    this._isRecoveringKey = true;
    
    this.log('[TUYA-TCP] [SYNC] Attempting intelligent Local Key auto-recovery...');
    
    try {
      const accessId = this.homey.settings.get('tuya_cloud_access_id');
      const accessKey = this.homey.settings.get('tuya_cloud_access_secret');
      const region = this.homey.settings.get('tuya_cloud_region') || 'eu';
      
      if (!accessId || !accessKey) {
        // Smart Life account link (User Code + QR) saved during pairing -> no IoT project needed.
        const recovered = await this._recoverKeyViaSharingSession().catch((e) => {
          this.log('[TUYA-TCP] Sharing key recovery error:', e.message);
          return false;
        });
        if (!recovered) {
          this.log('[TUYA-TCP] [ERR] Cannot auto-recover key: no Smart Life link or Cloud API credentials in app settings.');
        }
        this._keyRecoveryAttempts++;
        if (this._keyRecoveryAttempts >= 3) {this._keyRecoveryCooldown = Date.now();}
        this._isRecoveringKey = false;
        return;
      }
      
      const deviceId = this.getSettings().device_id;
      if (!deviceId) {
        this._isRecoveringKey = false;
        return;
      }

      const TuyaCloudAPI = require('./TuyaCloudAPI');
      const api = new TuyaCloudAPI({ accessId, accessKey, region, log: this.log.bind(this) });
      
      this.log(`[TUYA-TCP] [CLOUD] Fetching fresh local_key for device ${deviceId}...`);
      const res = await api.getDeviceInfo(deviceId);
      
      if (res && res.success && res.result && res.result.local_key) {
        const { normalizeLocalKey } = require('./UdpDiscoveryKeys');
        const newLocalKey = normalizeLocalKey(res.result.local_key) || res.result.local_key;
        this.log(`[TUYA-TCP] [OK] New local_key fetched successfully!`);
        
        // Update settings without triggering onSettings reload (or handle it correctly)
        await this.setSettings({ local_key: newLocalKey }).catch(err => this.error(err));
        
        if (this._client) {
          this._client.updateKey(newLocalKey);
          // The client will use the new key on its next auto-reconnect attempt
        }
        this.setWarning(localMsg(this, 'local_key_recovered', 'Local key auto-recovered successfully. Reconnecting...'));
      } else {
        this.log('[TUYA-TCP] [ERR] Cloud API returned failure or no local_key:', res);
        this.setWarning(localMsg(this, 'auto_recovery_failed', 'Auto-recovery failed. Please check your Cloud API credentials or re-pair.'));
      }
    } catch (err) {
      this.error('[TUYA-TCP] [ERR] Auto-recovery error:', err.message);
    }

    this._keyRecoveryAttempts++; // v9.0.40: Track attempts
    if (this._keyRecoveryAttempts >= 3) {
      this._keyRecoveryCooldown = Date.now(); // v9.0.40: Start cooldown
      this.log('[TUYA-TCP] [PAUSE] Key recovery max attempts reached, cooling down for 1 hour');
    }
    this._isRecoveringKey = false;
  }

  async onUninit() {
    try { require('../metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    this._destroyed = true; // v9.0.40: Set before cleanup
    CapabilityMapCache.invalidate(this); // v9.0.40: Release cache on uninit
    if (this._dpCache) { this._dpCache.destroy(); this._dpCache = null; }
    this._destroyDevice();
    if (super.onUninit) {
      await super.onUninit();
    }
  }

  async onDeleted() {
    try { require('../metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    this._destroyed = true; // v9.0.40: Set before cleanup
    CapabilityMapCache.invalidate(this); // v9.0.40: Release cache on deletion
    removeDeviceCache(this.getId()); // v9.0.40: Remove DP cache on deletion
    this._dpCache = null;
    this._destroyDevice();
    if (super.onDeleted) {
      await super.onDeleted();
    }
  }

  // --- Homey mDNS discovery (P2410) - _tuya._tcp when firmware advertises ---
  _discoveryDeviceId() {
    const settings = (typeof this.getSettings === 'function' && this.getSettings()) || {};
    const data = (typeof this.getData === 'function' && this.getData()) || {};
    return settings.device_id || data.id || data.deviceId || null;
  }

  onDiscoveryResult(discoveryResult) {
    const id = this._discoveryDeviceId();
    if (!id || !discoveryResult) {return false;}
    const rid = discoveryResult.id || discoveryResult.txt?.id;
    return String(rid) === String(id);
  }

  async onDiscoveryAvailable(discoveryResult) {
    this._applyDiscoveryAddress(discoveryResult, 'available');
  }

  onDiscoveryAddressChanged(discoveryResult) {
    this._applyDiscoveryAddress(discoveryResult, 'address-changed');
  }

  onDiscoveryLastSeenChanged(discoveryResult) {
    // Device advertising again - nudge reconnect if client idle
    if (this._destroyed) {return;}
    if (this._client && typeof this._client.connect === 'function' && !this._client.connected) {
      this._client.connect().catch(() => {});
    }
  }

  _applyDiscoveryAddress(discoveryResult, reason) {
    if (this._destroyed || !discoveryResult) {return;}
    const address = discoveryResult.address || discoveryResult.host;
    if (!address) {return;}
    const settings = (typeof this.getSettings === 'function' && this.getSettings()) || {};
    const current = settings.ip || settings.ip_address || '';
    if (current && current === address) {return;}
    this.log(`[DISC-MDNS] ${reason}: IP ${current || '(none)'} -> ${address}`);
    this.setSettings({ ip: address }).catch(() => {});
    if (this._client && typeof this._client.updateIP === 'function') {
      this._client.updateIP(address);
      this._client.connect().catch(() => {});
    }
  }

  /**
   * triggerFlowCard - Safe helper to trigger a device flow card using modern SDKv3 API
   * Follows strict SDK3 patterns for device-specific triggers.
   *
   * @param {string} cardId - Flow trigger card ID
   * @param {Object} [tokens={}] - Dynamic flow tokens
   * @param {Object} [state={}] - Flow card state
   * @returns {Promise<boolean>} - True if triggered successfully
   */
  async triggerFlowCard(cardId, tokens = {}, state = {}) {
    this.log(`[FLOW] [REC] Triggering card: ${cardId}`);
    try {
      let card = null;

      // 1. Try modern SDKv3 getDeviceTriggerCard
      if (this.homey.flow && typeof this.homey.flow.getDeviceTriggerCard === 'function') {
        try {
          card = this.homey.flow.getDeviceTriggerCard(cardId);
        } catch (e) {
          // If not found as device trigger
        }
      }

      if (card && typeof card.trigger === 'function') {
        await card.trigger(this, tokens, state);
        this.log(`[FLOW] [OK] Card triggered successfully: ${cardId}`);
        return true;
      } else {
        this.log(`[WARN] [FLOW] Card not found or trigger is not a function: ${cardId}`);
      }
    } catch (err) {
      this.error(`[ERR] [FLOW] Error triggering card ${cardId}:`, err.message);
    }
    return false;
  }

}

module.exports = TuyaLocalDevice;

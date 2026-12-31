'use strict';
const { lazy } = require('../utils/lazyRequire');
// v5.12.8: TuyaLocalDriver - Enhanced driver with 3 pairing methods
// Method 1: SmartLife QR code scan (email+password, no IoT developer account)
// Method 2: Tuya IoT Platform API (apiKey+apiSecret, needs developer account)
// Method 3: Manual (user enters device_id + local_key + IP directly)
// Patterns from: tuya-local (HA), LocalTuya, TinyTuya, rebtor, heszegi
const Homey = require('homey');
const { localMsg } = require('../utils/LocalizedMessage'); // P3070 localized pair/repair errors
const TuyaSmartLifeAuth = lazy(() => require('./TuyaSmartLifeAuth'), { name: 'TuyaSmartLifeAuth' }); // P2931 lazy
const TuyaZigbeeBridge = require('./TuyaZigbeeBridge');
// P3065: qrcode is only needed during Tuya-cloud QR pairing; load it on first use instead of at boot.
let _qrcode = null;
const QRCode = { toDataURL: (...a) => (_qrcode || (_qrcode = require('qrcode'))).toDataURL(...a) };
const TuyaCloudAPI = lazy(() => require('./TuyaCloudAPI'), { name: 'TuyaCloudAPI' }); // P2931 lazy
const { createWiFiConnectionStore } = require('../wifi/WiFiConnectionPolicy');
const { normalizeRegion, normalizeAppSchema, listRegionsForUi } = require('./TuyaAuthCatalog');
const {
  collectLanDevices,
  matchCloudToLan,
  probeLocalCredentials,
  maxDiscover,
} = require('./TuyaPairingOrchestrator');
const { normalizeLocalKey } = require('./UdpDiscoveryKeys');

/**
 * P3405: Official Tuya cloud/LAN category codes per dedicated wifi_* driver.
 * Used as a soft filter during SmartLife/IoT pairing (_filterByExpectedCategory falls back
 * to the full device list if 0 devices match, so it never hides a user's device).
 */
const DRIVER_TUYA_CATEGORIES = Object.freeze({
  wifi_plug: ['cz', 'pc', 'kg', 'tdq'],
  wifi_power_strip: ['pc', 'cz', 'kg'],
  wifi_switch: ['kg', 'tdq', 'cz', 'pc', 'wxkg'],
  wifi_switch_2gang: ['kg', 'tdq', 'pc'],
  wifi_switch_3gang: ['kg', 'tdq', 'pc'],
  wifi_switch_4gang: ['kg', 'tdq', 'pc'],
  wifi_light: ['dj', 'dd', 'fwd', 'xdd', 'dc', 'gyd', 'tyndj'],
  wifi_led_strip: ['dd', 'dj', 'dc', 'fwd'],
  wifi_dimmer: ['tgq', 'tgkg', 'dj'],
  wifi_cover: ['cl', 'clkg', 'jdcljqr'],
  wifi_garage_door: ['ckmkzq', 'cl', 'kg'],
  wifi_thermostat: ['wk', 'wkf', 'qn', 'kt'],
  wifi_heater: ['qn', 'wk', 'rs'],
  wifi_heat_pump: ['rs', 'kt', 'wk', 'qn'],
  wifi_fan: ['fs', 'fskg', 'fsd', 'kj'],
  wifi_air_purifier: ['kj', 'cs', 'jsq'],
  wifi_humidifier: ['jsq', 'cs', 'kj'],
  wifi_dehumidifier: ['cs', 'jsq', 'kj'],
  wifi_air_quality: ['hjjcy', 'co2bj', 'pm25', 'jqbj', 'voc', 'wsdcg'],
  wifi_sensor: ['mcs', 'pir', 'wsdcg', 'sj', 'ywbj', 'rqbj', 'hps', 'ldcg', 'zd'],
  wifi_siren: ['sgbj', 'mal', 'bj'],
  wifi_camera: ['sp', 'ipc'],
  wifi_doorbell: ['sp', 'ipc', 'ms'],
  wifi_door_lock: ['ms', 'jtmspro', 'jtmsbh', 'mk', 'videolock'],
  wifi_robot_vacuum: ['sd'],
  wifi_pet_feeder: ['cwwsq', 'cwysj'],
  wifi_water_valve: ['sfkzq', 'kg', 'cz'],
  wifi_water_tank_monitor: ['ywcgq', 'sj', 'wsdcg'],
  wifi_ir_remote: ['wnykq', 'infrared_ac', 'infrared_tv', 'infrared_stb', 'infrared_box', 'infrared_fan', 'infrared_light', 'qt', 'ir'],
  wifi_ev_charger: ['qbc', 'cdz', 'cz'],
  wifi_kettle: ['bh', 'kfj', 'cz'],
});

class TuyaLocalDriver extends Homey.Driver {
  
  /** Safe app getter to prevent proxy crash */
  get safeApp() {
    try { if (!this.homey || this.homey.isDestroyed) {return null;} return this.homey.app; } catch(e) { return null; }
  }

  async onInit() {
    this.log('TuyaLocalDriver init');
    this._auth = null;
    this._discovery = null;
  }

  /**
   * P2621 + P3405: Dedicated wifi_* drivers inherit official Tuya category Sets from
   * DRIVER_TUYA_CATEGORIES (or override). Empty / unset (e.g. wifi_generic) = accept all.
   * @returns {Set<string>|null}
   */
  getExpectedTuyaCategories() {
    const id = this.id || '';
    const list = DRIVER_TUYA_CATEGORIES[id];
    return Array.isArray(list) && list.length ? new Set(list) : null;
  }

  /** Soft-filter cloud/LAN list for dedicated category drivers. */
  _filterByExpectedCategory(devices) {
    const cats = this.getExpectedTuyaCategories?.();
    if (!cats || !(cats instanceof Set) || cats.size === 0) {return devices;}
    const matched = (devices || []).filter((d) => {
      const c = String(d.category || d.tuya_category || '').toLowerCase();
      if (!c) {return true;} // unknown category - still show (user can pick)
      return cats.has(c);
    });
    // If filter emptied the list, fall back to full list (better UX than empty pair)
    return matched.length ? matched : devices;
  }

  // v9.0.40: Clean up auth and discovery on driver uninit
  async onUninit() {
    if (this._auth) {
      this._auth = null;
    }
    if (this._discovery) {
      if (typeof this._discovery.stop === 'function') {
        this._discovery.stop();
      }
      this._discovery = null;
    }
    this.log('TuyaLocalDriver uninit');
  }

  /**
   * Defensive override to prevent "could not get device by ID" crashes
   * especially during deserialization or pairing of sub-devices.
   */
  getDeviceById(id) {
    try {
      return super.getDeviceById(id);
    } catch (err) {
      this.error(`[CRASH-PREVENTION] Could not get device by id: ${id} - ${err.message}`);
      return null;
    }
  }

  _toLocalFirstPairDevice(device, pairingMode = 'ad_hoc') {
    const id = device.id || device.device_id;
    const localKey = normalizeLocalKey(device.local_key || device.localKey || device.key)
      || device.local_key || device.localKey || device.key;
    const ip = device.ip || device.ip_address || device.device_ip || '';
    const version = device.version || device.protocol_version || 'auto';
    const name = device.name || (id ? `Tuya ${String(id).slice(-6)}` : 'Tuya WiFi Device');

    let badge = '';
    if (device.brand && device.deviceType) {
      badge = `[${device.brand} - ${device.deviceType}] `;
    } else if (device.brand) {
      badge = `[${device.brand}] `;
    } else if (device.deviceType) {
      badge = `[${device.deviceType}] `;
    }

    // P2935: gateway sub-device (tinytuya import node_id/cid + parent) - routed via the gateway session
    const cid = device.cid || device.node_id || '';
    const gwId = device.gateway_id || device.parent || (device.gateway && device.gateway.id) || '';
    const gw = device.gateway || {};
    const sub = cid && gwId ? {
      cid: String(cid),
      gateway_id: String(gwId),
      gateway_local_key: normalizeLocalKey(gw.key || device.gateway_local_key) || gw.key || device.gateway_local_key || '',
      gateway_ip: gw.ip || device.gateway_ip || '',
      gateway_protocol_version: gw.version || device.gateway_protocol_version || 'auto',
    } : null;

    const store = createWiFiConnectionStore({
      pairingMode,
      transport: 'lan_tcp',
      localDiscovery: true,
      cloudFallback: false,
      cloudMirroring: false,
    });
    if (sub) {Object.assign(store, sub);}
    // P2956 (forum 154077 #491, Andi): keep DP1's enum range from the cloud DP table when present.
    try {
      const r1 = require('./CloudDpTable').enumRange(device, 1);
      if (r1) {store.cloud_dp_range_1 = r1.slice(0, 32);}
    } catch (_e) { /* optional */ }
    // P3372 (forum 146735 #509): keep the cloud fault bitmap DP + labels for the generic decoder.
    try {
      const f = require('../tuya/FaultBitmapAlarms').findFaultDp(device);
      if (f) { store.cloud_fault_dp = f.dp; store.cloud_fault_labels = f.labels; }
    } catch (_e) { /* optional */ }
    // P3371 (forum 146735 #503): record whether the cloud DP table has a position DP, so an
    // open/stop/close-only motor translates position targets from the first command. No table -> unset.
    try {
      const dt = require('./CloudDpTable');
      const r1c = dt.enumRange(device, 1) || [];
      const isCover = r1c.some((v) => /^(open|close|stop|fz|zz)$/i.test(String(v)));
      const has = isCover ? require('../covers/NoPositionCover').cloudTableHasPosition(dt.readTable(device)) : null;
      if (typeof has === 'boolean') {store.cloud_has_position_dp = has;}
    } catch (_e) { /* optional */ }
    return {
      name: badge + name,
      data: { id },
      store,
      settings: {
        device_id: id,
        local_key: localKey,
        ip_address: ip,
        protocol_version: version,
        product_id: device.product_id || '',
        category: device.category || '',
        zb_model_id: device.product_id || '',
        zb_manufacturer_name: device.product_name || device.name || '',
      },
    };
  }

  async _matchCloudAndLan(cloudDevices) {
    // P2411: max discovery every pair - UDP burst + TCP/6668 force + mDNS
    const lanDevices = await collectLanDevices(this, {
      timeoutMs: 12000,
      forceScan: true,
      forceTcpScan: true,
      max: true,
    });
    const devices = matchCloudToLan(cloudDevices, lanDevices);
    return {
      devices,
      lan_count: lanDevices.length,
      cloud_count: (cloudDevices || []).length,
      lan_stats: {
        udp: lanDevices.filter((d) => String(d.source || '').includes('udp')).length,
        tcp: lanDevices.filter((d) => String(d.source || '').includes('tcp')).length,
        mdns: lanDevices.filter((d) => String(d.source || '').includes('mdns')).length,
      },
    };
  }

  /** P3408: Expose OEM white-label brand list & localized SmartLife pairing advice to pair/repair views. */
  _registerWhiteLabelHandlers(session) {
    if (!session || typeof session.setHandler !== 'function') {return;}
    const catalog = require('./TuyaWhiteLabelCatalog');
    const lang = (() => {
      try { return this.homey?.i18n?.getLanguage?.() || 'en'; } catch (_e) { return 'en'; }
    })();
    session.setHandler('listWhiteLabelBrands', async () => catalog.listBrandsForUi());
    session.setHandler('getWhiteLabelAdvice', async (data) => {
      const q = typeof data === 'string' ? data : (data && (data.brand || data.query)) || '';
      const advice = catalog.keyRetrievalAdvice(q);
      return { ...advice, tip: catalog.getLocalizedPairingTip(q, lang) };
    });
  }

  async onPair(session) {
    let pairMethod = 'manual';
    let discoveredDevices = [];
    let lastLanScanCount = 0;
    this._registerWhiteLabelHandlers(session);

    // Handler to auto-fill saved IoT Platform credentials from global app settings
    session.setHandler('getSavedCredentials', async () => {
      const accessId = this.homey.settings.get('tuya_cloud_access_id');
      const accessSecret = this.homey.settings.get('tuya_cloud_access_secret');
      const region = this.homey.settings.get('tuya_cloud_region');
      // SECURITY: never echo the Access Secret back into the pairing webview.
      // Server-side handlers read it from Homey settings when the field is left empty.
      return {
        hasSaved: !!(accessId && accessSecret),
        hasSecret: !!accessSecret,
        hasSharingSession: !!this._loadSharingSession(),
        accessId: accessId || '',
        accessSecret: '',
        region: normalizeRegion(region || 'eu'),
        language: (() => {
          try { return this.homey.i18n.getLanguage() || ''; } catch (_e) { return ''; }
        })(),
        regions: listRegionsForUi(),
      };
    });

    // Handler: user selects pairing method
    session.setHandler('set_pair_method', async (method) => {
      pairMethod = method;
      this.log('Pairing method:', method);
      return true;
    });

    // --- Method 1: SmartLife QR code login ---
    session.setHandler('smartlife_get_qr', async (data) => {
      const { region, schema, autoRegion, userCode } = data || {};
      this._auth = new TuyaSmartLifeAuth({
        region: normalizeRegion(region || 'eu'),
        log: this,
        autoRegion: autoRegion !== false,
      });
      const result = await this._auth.getQRCodeWithRegionFallback(userCode || null, normalizeAppSchema(schema || 'smartlife'));
      return result;
    });

    session.setHandler('smartlife_poll_qr', async () => {
      if (!this._auth) { return { success: false, error: 'No auth session' }; }
      const res = await this._auth.pollQRLogin(120000);
      if (res && res.success && res.session) { this._saveSharingSession(res.session); delete res.session; }
      return res;
    });

    session.setHandler('smartlife_get_devices', async () => {
      pairMethod = 'cloud_key_lookup';
      if (!this._auth) { return { success: false, error: 'Not authenticated' }; }
      const cloudResult = await this._auth.getDevicesWithLocalKeys();
      if (!cloudResult.success) { return cloudResult; }
      const matched = await this._matchCloudAndLan(cloudResult.devices);
      discoveredDevices = matched.devices;
      return { success: true, ...matched };
    });

    // --- Method 2: IoT Platform API ---
    session.setHandler('iot_login', async (data) => {
      pairMethod = 'cloud_key_lookup';
      const { accessId, accessSecret, region, autoRegion } = data;
      this._auth = new TuyaSmartLifeAuth({
        region: normalizeRegion(region || 'eu'),
        log: this,
        autoRegion: autoRegion !== false,
      });
      const loginRes = await this._auth.loginWithApiKey(accessId, accessSecret);
      if (!loginRes.success) { throw new Error(loginRes.error); }
      const devRes = await this._auth.getDevicesWithLocalKeys();
      if (!devRes.success) { throw new Error(devRes.error); }
      const matched = await this._matchCloudAndLan(devRes.devices);
      discoveredDevices = matched.devices;
      return { count: discoveredDevices.length, ...matched };
    });

    // --- Method 3: Manual ---
    session.setHandler('manual_add', async (data) => {
      // P2931: normalise manual entries (IP with port/spaces, v3.3 / 3.22 labels, key spacing)
      const { normalizeIp, normalizeVersion } = require('./ManualEntryNormalizer');
      const device_id = data.device_id ? String(data.device_id).trim() : data.device_id;
      const local_key = data.local_key ? normalizeLocalKey(data.local_key) || data.local_key : data.local_key;
      const ip_address = data.ip_address ? normalizeIp(data.ip_address) || undefined : data.ip_address;
      const protocol_version = data.protocol_version ? normalizeVersion(data.protocol_version) : data.protocol_version;
      const { name } = data;
      if (!device_id || !local_key) { throw new Error(localMsg(this, 'creds_required', 'Device ID and Local Key required')); }
      pairMethod = 'ad_hoc';

      const probeResult = await probeLocalCredentials({
        id: device_id,
        key: local_key,
        ip: ip_address || undefined,
        version: protocol_version || 'auto',
        ipHints: await this._recentLanIps(),
      }, (...a) => this.log(...a));
      if (!probeResult.ok && data.force !== true) {
        throw new Error(localMsg(this, 'lan_probe_creds', 'Cannot reach device with these credentials: __reason__. Check the local_key (it changes on every re-pair) and the IP. Tried protocols 3.1\u20133.5. You can still add it offline (it will keep retrying on the LAN).', { reason: probeResult.reason }));
      }
      if (!probeResult.ok) {this.log('[PAIR] LAN probe failed - adding device anyway (user forced, will retry in background)');}

      return [this._toLocalFirstPairDevice({
        id: device_id,
        local_key,
        ip: ip_address || probeResult.ip || '',
        name: name || 'Tuya WiFi Device',
        version: probeResult.version || protocol_version || 'auto',
      }, 'ad_hoc')];
    });

    // --- Unified UI Login Handler (from configure.html) ---
    session.setHandler('login', async (data) => {
      try {
        if (data.mode === 'simple') {
          pairMethod = 'cloud_key_lookup';
          const accessId = this.homey.settings.get('tuya_cloud_access_id');
          const accessSecret = this.homey.settings.get('tuya_cloud_access_secret');
          const settingsRegion = this.homey.settings.get('tuya_cloud_region');
          const autoRegionSetting = this.homey.settings.get('tuya_cloud_auto_region');
          const autoRegion = data.autoRegion !== false && autoRegionSetting !== false && autoRegionSetting !== '0';
          const region = normalizeRegion(data.region || settingsRegion || 'eu');

          if (!accessId || !accessSecret) {
            throw new Error(localMsg(this, 'cloud_creds_settings', 'Please configure Tuya Access ID and Access Secret first in App Settings.'));
          }

          const cloudApi = new TuyaCloudAPI({
            accessId,
            accessKey: accessSecret,
            region,
            log: this,
          });

          // WHY(P2471/P2476): email OR phone (+ country code); authorized-login + auto-region/schema.
          const username = data.email || data.username || data.phone || '';
          const loginRes = await cloudApi.login(username, data.password, {
            countryCode: data.countryCode,
            schema: data.schema || 'tuyaSmart',
            region,
            autoRegion,
            email: data.email,
            phone: data.phone,
          });
          if (!loginRes.success) {
            throw new Error(loginRes.msg || 'Easy login failed. Check email/phone, password, Region.');
          }

          // Persist winning region so next pair / settings stay aligned
          const usedRegion = normalizeRegion(loginRes.region || cloudApi.region || region);
          try {
            await this.homey.settings.set('tuya_cloud_region', usedRegion);
          } catch (_e) { /* soft */ }

          const uid = loginRes.result && loginRes.result.uid;
          if (!uid) {
            throw new Error('Failed to retrieve user UID from login response.');
          }

          this._auth = new TuyaSmartLifeAuth({ region: usedRegion, log: this, autoRegion: true });
          const authRes = await this._auth.loginWithApiKey(accessId, accessSecret);
          if (!authRes.success) {
            throw new Error(authRes.error || 'API Login failed');
          }

          this._auth.tokenInfo.uid = uid;

          const devRes = await this._auth.getDevicesWithLocalKeys();
          if (!devRes.success) {
            throw new Error(devRes.error || 'Failed to fetch devices with local keys');
          }

          const matched = await this._matchCloudAndLan(devRes.devices);
          discoveredDevices = matched.devices;
          return { count: discoveredDevices.length, region: usedRegion, schema: loginRes.schema, ...matched };
        } else if (data.mode === 'cloud' || data.mode === 'smartlife') {
          pairMethod = 'cloud_key_lookup';
          this._auth = new TuyaSmartLifeAuth({
            region: normalizeRegion(data.region || 'eu'),
            log: this,
            autoRegion: data.autoRegion !== false,
          });
          // Empty secret field -> use the one saved in App Settings (never sent to the webview).
          const accessId = data.accessId || this.homey.settings.get('tuya_cloud_access_id');
          const accessSecret = data.accessSecret || (accessId === this.homey.settings.get('tuya_cloud_access_id')
            ? this.homey.settings.get('tuya_cloud_access_secret') : '');
          if (!accessId || !accessSecret) { throw new Error(localMsg(this, 'cloud_creds_required', 'Access ID and Access Secret required (or save them in App Settings).')); }
          const loginRes = await this._auth.loginWithApiKey(accessId, accessSecret);
          if (!loginRes.success) { throw new Error(loginRes.error || 'API Login failed'); }

          const devRes = await this._auth.getDevicesWithLocalKeys();
          if (!devRes.success) { throw new Error(devRes.error || 'Failed to fetch devices'); }

          const matched = await this._matchCloudAndLan(devRes.devices);
          discoveredDevices = matched.devices;
          return { count: discoveredDevices.length, ...matched };
        } else if (data.mode === 'smartlife_qr') {
          pairMethod = 'cloud_key_lookup';
          this._auth = new TuyaSmartLifeAuth({
            region: normalizeRegion(data.region || 'eu'),
            log: this,
            autoRegion: data.autoRegion !== false,
          });
          const schema = normalizeAppSchema(data.schema || 'smartlife');
          const userCode = String(data.userCode || '').trim() || null;
          const qrRes = await this._auth.getQRCodeWithRegionFallback(userCode, schema);
          if (!qrRes.success) { throw new Error(qrRes.error || 'Failed to fetch QR'); }
          const usedSchema = qrRes.schema || schema;
          const qrUrl = qrRes.qrContent || `${usedSchema}://qrLogin?token=${qrRes.qrCode}`;
          const localQrBase64 = await QRCode.toDataURL(qrUrl, { margin: 1, scale: 5 });
          return {
            qrCode: qrRes.qrCode,
            qrContent: qrUrl,
            mode: qrRes.mode || 'legacy_qr',
            localQrImage: localQrBase64,
            schema: usedSchema,
            region: qrRes.region || this._auth.region,
          };
        }
        throw new Error(localMsg(this, 'unsupported_mode', 'Unsupported mode or missing credentials.'));
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    // --- Poll QR ---
    session.setHandler('poll_qr', async () => {
      pairMethod = 'cloud_key_lookup';
      if (!this._auth) { return { success: false, error: 'No auth session' }; }
      const pollRes = await this._auth.pollQRLogin(120000);
      if (!pollRes.success) { throw new Error(pollRes.error); }
      if (pollRes.session) {this._saveSharingSession(pollRes.session);}
      this._auth.onSharingSessionUpdate = (sess) => this._saveSharingSession(sess);
      const devRes = await this._auth.getDevicesWithLocalKeys();
      if (!devRes.success) { throw new Error(devRes.error); }
      const matched = await this._matchCloudAndLan(devRes.devices);
      discoveredDevices = matched.devices;
      return { count: discoveredDevices.length, ...matched };
    });

    session.setHandler('configure', async (data) => {
      pairMethod = 'ad_hoc';
      const probe = await probeLocalCredentials({
        id: data.device_id,
        key: data.local_key,
        ip: data.ip || undefined,
        version: data.protocol_version || 'auto',
        ipHints: await this._recentLanIps(),
      }, (...a) => this.log(...a));
      if (!probe.ok && data.force !== true) {
        throw new Error(localMsg(this, 'lan_probe_failed', 'LAN probe failed: __reason__. Check IP / local_key, or tick "add anyway" to create the device offline (it keeps retrying on the LAN).', { reason: probe.reason }));
      }
      if (!probe.ok) {this.log('[PAIR] LAN probe failed - device added offline on user request');}
      discoveredDevices = [{
        id: data.device_id,
        name: data.name || 'Tuya WiFi Device',
        local_key: data.local_key,
        ip: data.ip || probe.ip || '',
        version: probe.version || data.protocol_version || 'auto',
        pairingMode: 'ad_hoc',
      }];
      return true;
    });

    // P2954 (forum 154077 #526/#527): optional driver suggestion from probed dps; null = no opinion.
    session.setHandler('suggest_driver', async (data) => {
      const { suggestDriverFromDps } = require('./TuyaPairingOrchestrator');
      if (data && data.dps) {
        const suggested = suggestDriverFromDps(data.dps, data.schema);
        return { current: this.id, suggested: suggested && suggested !== this.id ? suggested : null };
      }
      // P2956: no dps given -> look at discovered devices that carry a cloud DP table.
      const { sampleDps, toSchema } = require('./CloudDpTable');
      const hints = [];
      for (const d of discoveredDevices.slice(0, 200)) {
        const sug = suggestDriverFromDps(sampleDps(d), toSchema(d));
        if (sug && sug !== this.id) {hints.push({ name: d.name || d.id, suggested: sug });}
      }
      return { current: this.id, suggested: null, hints: hints.slice(0, 20) };
    });

    // --- Standard list_devices handler ---
    session.setHandler('list_devices', async () => {
      if (!discoveredDevices.length) {
        // WHY(P3710, forum 140352 #2384): if the user ran a LAN scan (which found devices)
        // and clicked Next without submitting a Local Key via Add this device, surface an
        // actionable message instead of an empty list (no devices found).
        if (lastLanScanCount > 0) {
          throw new Error(localMsg(
            this,
            'lan_scan_needs_local_key',
            'LAN scan found __count__ device(s), but Tuya LAN devices require a Local Key before they can be added. Go back, pick an IP from the scan, paste its Local Key, and click "Add this device" (or use SmartLink QR / IoT Platform to fetch keys automatically).',
            { count: lastLanScanCount },
          ));
        }
        return [];
      }
      const filtered = this._filterByExpectedCategory(discoveredDevices);
      const pairable = filtered.filter((d) => d.local_key);
      if (!pairable.length) {
        // WHY(P3718, forum #2384/#2385): discovered devices without a local_key
        // (cloud list matched nothing on LAN, or keys not fetched) used to render
        // as a silent empty list ("no devices found"). Surface counters + next step.
        const missingKey = filtered.filter((d) => !d.local_key).length;
        throw new Error(localMsg(
          this,
          'discovered_without_local_key',
          'Found __discovered__ device(s), but none can be added yet: __missing__ without a Local Key, __filtered__ outside this driver category. Go back and use SmartLink QR / IoT Platform to fetch Local Keys, or enter Device ID + Local Key manually, then click "Add this device".',
          {
            discovered: discoveredDevices.length,
            missing: missingKey,
            filtered: Math.max(0, discoveredDevices.length - filtered.length),
          },
        ));
      }
      return pairable
        .map((d) => this._toLocalFirstPairDevice(d, d.pairingMode || pairMethod || 'ad_hoc'));
    });

    // --- v9.0.406: ONE-CLICK AUTO-PAIR ---
    // Full chain with ZERO user input when IoT credentials are saved in App
    // Settings: API login -> devices+local keys -> LAN match -> ready to create.
    // The configure.html "[PWR] Appairage automatique" button calls this once.
    session.setHandler('one_click_auto_pair', async () => {
      try {
        const accessId = this.homey.settings.get('tuya_cloud_access_id');
        const accessSecret = this.homey.settings.get('tuya_cloud_access_secret');
        const region = normalizeRegion(this.homey.settings.get('tuya_cloud_region') || 'eu');
        if ((!accessId || !accessSecret) && this._loadSharingSession()) {
          // Re-use the Smart Life account link from a previous QR scan (no new scan needed).
          pairMethod = 'cloud_key_lookup';
          this._auth = TuyaSmartLifeAuth.fromSharingSession(this._loadSharingSession(), { log: this });
          this._auth.onSharingSessionUpdate = (sess) => this._saveSharingSession(sess);
          const devRes = await this._auth.getDevicesWithLocalKeys();
          if (!devRes.success) { throw new Error(`${devRes.error || 'Smart Life link expired'} - scan the QR again.`); }
          const matched = await this._matchCloudAndLan(devRes.devices);
          discoveredDevices = matched.devices;
          const pairable = discoveredDevices.filter((d) => d.local_key);
          return { success: true, count: pairable.length, cloud_count: matched.cloud_count, lan_count: matched.lan_count, devices: pairable.map((d) => ({ id: d.id, name: d.name, ip: d.ip, category: d.category })), region: 'smartlife' };
        }
        if (!accessId || !accessSecret) {
          return {
            success: false,
            error: 'missing_credentials',
            message: 'No IoT credentials saved. Use Smart Life QR (one scan) or save Access ID/Secret in App Settings once.',
          };
        }

        pairMethod = 'cloud_key_lookup';
        this._auth = new TuyaSmartLifeAuth({ region, log: this, autoRegion: true });
        const loginRes = await this._auth.loginWithApiKey(accessId, accessSecret);
        if (!loginRes.success) { throw new Error(loginRes.error || 'API login failed'); }
        const devRes = await this._auth.getDevicesWithLocalKeys();
        if (!devRes.success) { throw new Error(devRes.error || 'Failed to fetch devices with local keys'); }

        let matched = await this._matchCloudAndLan(devRes.devices);
        let emptyMessage;
        if (!(matched.devices || []).some((d) => d.local_key)) {
          const recovered = await require('./AutoPairFallback').recoverAutoPair(this, this._auth, devRes, matched, TuyaSmartLifeAuth);
          this._auth = recovered.auth;
          matched = recovered.matched;
          emptyMessage = recovered.message;
        }
        discoveredDevices = matched.devices;
        const pairable = discoveredDevices.filter((d) => d.local_key);
        this.log(`[TuyaLocal] one-click auto-pair: ${pairable.length} device(s) ready (cloud: ${matched.cloud_count}, LAN: ${matched.lan_count})`);
        return {
          success: true,
          count: pairable.length,
          cloud_count: matched.cloud_count,
          lan_count: matched.lan_count,
          // SECURITY: no local_key in the webview payload (kept server-side for list_devices).
          devices: pairable.map((d) => ({ id: d.id, name: d.name, ip: d.ip, category: d.category })),
          region: this._auth._mode === 'sharing' ? 'smartlife' : this._auth.region,
          ...emptyMessage ? { message: emptyMessage } : {},
        };
      } catch (err) {
        return { success: false, error: err.message };
      }
    });


    // P2935: tinytuya wizard export (devices.json / snapshot.json) -> pairable list, sub-devices
    // carry cid + gateway credentials automatically. Pure parsing, nothing sent anywhere.
    session.setHandler('tinytuya_import', async (data) => {
      const { parseImport } = require('./TinyTuyaImport');
      const r = parseImport(data && (data.text || data.json || data));
      if (r.error) {throw new Error('Invalid tinytuya JSON');}
      const raw = r.devices
        .filter((d) => d.key || (d.subDevice && d.gateway && d.gateway.key))
        .map((d) => ({
          id: d.id, local_key: d.key || (d.gateway && d.gateway.key), ip: d.ip || (d.gateway && d.gateway.ip) || '',
          version: d.version || 'auto', name: d.name, product_id: d.productId || '', category: d.category || '',
          cid: d.subDevice ? d.cid : '', parent: d.subDevice ? d.parent : '', gateway: d.gateway,
          pairingMode: 'tinytuya_import',
        }));
      // P2936: feed the standard list_devices view
      discoveredDevices = raw;
      pairMethod = 'tinytuya_import';
      return raw.map((d) => this._toLocalFirstPairDevice(d, 'tinytuya_import'));
    });

    session.setHandler('detect_gateways', async () => {
      if (!discoveredDevices.length) {return {success:false};}
      return {success:true, gateways: TuyaZigbeeBridge.identifyGateways(discoveredDevices)};
    });

    session.setHandler('get_sub_devices', async (data) => {
      const r = TuyaZigbeeBridge.identifySubDevices(discoveredDevices, data.gatewayId);
      if (!r.gateway) {return {success:false};}
      return {success:true, gateway:r.gateway, subDevices:r.subDevices};
    });
    // --- LAN max discovery (UDP + TCP/6668 + mDNS) ---
    session.setHandler('lan_discover', async () => {
      try {
        const res = await maxDiscover(this, { timeoutMs: 12000 });
        if (res && res.success !== false) {
          const n = (res.stats && res.stats.total) || (Array.isArray(res.devices) ? res.devices.length : 0);
          if (n > 0) { lastLanScanCount = n; }
        }
        return res;
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    session.setHandler('max_discover', async () => {
      try {
        const res = await maxDiscover(this, { timeoutMs: 14000, forceTcpScan: true });
        if (res && res.success !== false) {
          const n = (res.stats && res.stats.total) || (Array.isArray(res.devices) ? res.devices.length : 0);
          if (n > 0) { lastLanScanCount = n; }
        }
        return res;
      } catch (err) {
        return { success: false, error: err.message };
      }
    });
  }

  /**
   * Smart Life sharing session (User Code + QR) persisted in Homey app settings only.
   * Contains tokens - never logged, never returned to webviews, never committed.
   */
  _loadSharingSession() {
    try {
      const s = this.homey.settings.get('tuya_sharing_session');
      return s && s.endpoint && s.tokenInfo && s.tokenInfo.refresh_token ? s : null;
    } catch (_e) { return null; }
  }

  _saveSharingSession(session) {
    try {
      if (session && session.endpoint && session.tokenInfo) {this.homey.settings.set('tuya_sharing_session', session);}
    } catch (_e) { /* soft */ }
  }

  /** Recent advertising IPs for manual probe hints */
  async _recentLanIps() {
    try {
      const lan = await collectLanDevices(this, {
        timeoutMs: 4000,
        forceScan: false,
        forceTcpScan: false,
        max: false,
      });
      return lan.map((d) => d.ip).filter(Boolean);
    } catch (_e) {
      return [];
    }
  }

  // Homey discovery strategy (tuya_wifi / _tuya._tcp) - accept any result with id
  onDiscoveryResult(discoveryResult) {
    return !!(discoveryResult && (discoveryResult.id || discoveryResult.address));
  }

  async onDiscoveryAvailable(discoveryResult) {
    this.log('[DISC-MDNS] Advertising:', discoveryResult?.id, discoveryResult?.address);
  }

  onDiscoveryAddressChanged(discoveryResult) {
    this.log('[DISC-MDNS] IP changed:', discoveryResult?.id, discoveryResult?.address);
  }

  onDiscoveryLastSeenChanged() {}

  async onRepair(session, device) {
    this._registerWhiteLabelHandlers(session);
    // Repair re-uses pair/configure.html (manual tab): update key/IP/protocol in place.
    session.setHandler('getSavedCredentials', async () => ({
      hasSaved: !!(this.homey.settings.get('tuya_cloud_access_id') && this.homey.settings.get('tuya_cloud_access_secret')),
      hasSharingSession: !!this._loadSharingSession(),
      accessId: this.homey.settings.get('tuya_cloud_access_id') || '',
      accessSecret: '',
      region: normalizeRegion(this.homey.settings.get('tuya_cloud_region') || 'eu'),
      regions: listRegionsForUi(),
      repair: true,
    }));
    session.setHandler('configure', async (data) => {
      const settings = {};
      if (data && data.local_key) {settings.local_key = normalizeLocalKey(data.local_key) || data.local_key;}
      const mn = require('./ManualEntryNormalizer');
      if (data && data.ip) {settings.ip_address = mn.normalizeIp(data.ip) || data.ip;}
      if (data && data.protocol_version) {settings.protocol_version = mn.normalizeVersion(data.protocol_version);}
      if (!Object.keys(settings).length) {throw new Error(localMsg(this, 'nothing_to_update', 'Nothing to update'));}
      await device.setSettings(settings);
      // setSettings() from code does not fire onSettings -> push to the live LAN client.
      try {
        if (settings.local_key && device._client) {device._client.updateKey(settings.local_key);}
        if (settings.protocol_version && device._client && settings.protocol_version !== 'auto') {device._client.setPreferredVersion(settings.protocol_version);}
        if (settings.ip_address && device._client) {device._client.updateIP(settings.ip_address);}
      } catch (_e) { /* soft */ }
      return true;
    });
    // P3072c: secret-free reachability panel + one-shot UDP re-probe (adopts a new IP if heard).
    session.setHandler('repair_status', async () => {
      const { buildRepairStatus } = require('./LanRepairStatus');
      const app = this.homey && this.homey.app;
      return buildRepairStatus(device, (app && app._tuyaUDPDiscovery) || null);
    });
    session.setHandler('re_probe', async () => {
      const { reprobe } = require('./LanRepairStatus');
      const app = this.homey && this.homey.app;
      let disc = (app && app._tuyaUDPDiscovery) || null;
      if (!disc && app && typeof app.ensureTuyaUDPDiscovery === 'function') {disc = await app.ensureTuyaUDPDiscovery().catch(() => null);}
      return reprobe(device, disc);
    });
    session.setHandler('update_credentials', async (data) => {
      const settings = {};
      if (data.local_key) {settings.local_key = data.local_key;}
      const mn = require('./ManualEntryNormalizer');
      if (data.ip_address) {settings.ip_address = mn.normalizeIp(data.ip_address) || data.ip_address;}
      if (data.protocol_version) {settings.protocol_version = mn.normalizeVersion(data.protocol_version);}
      await device.setSettings(settings);
      return true;
    });

    // Refresh local key from cloud
    session.setHandler('refresh_key', async (data) => {
      const { region } = data || {};
      const accessId = (data && data.accessId) || this.homey.settings.get('tuya_cloud_access_id');
      const accessKey = (data && data.accessKey) || this.homey.settings.get('tuya_cloud_access_secret');
      let auth;
      if (accessId && accessKey) {
        auth = new TuyaSmartLifeAuth({ region: region || this.homey.settings.get('tuya_cloud_region') || 'eu', log: this, autoRegion: true });
        const loginResult = await auth.loginWithApiKey(accessId, accessKey);
        if (!loginResult.success) {return loginResult;}
      } else if (this._loadSharingSession()) {
        auth = TuyaSmartLifeAuth.fromSharingSession(this._loadSharingSession(), { log: this });
        auth.onSharingSessionUpdate = (sess) => this._saveSharingSession(sess);
      } else {
        return { success: false, error: 'No cloud link configured: scan the Smart Life QR during pairing or save IoT credentials in App Settings.' };
      }
      const devResult = await auth.getDevicesWithLocalKeys();
      if (!devResult.success) {return devResult;}
      const devId = device.getSettings().device_id;
      const found = devResult.devices.find(d => d.id === devId);
      if (found && found.local_key) {
        const settings = { local_key: found.local_key };
        if (found.ip) {settings.ip_address = found.ip;}
        await device.setSettings(settings);
        if (typeof device.onLocalKeyRefreshed === 'function') { try { await device.onLocalKeyRefreshed(found.local_key); } catch (_e) { /* soft */ } }
        // SECURITY: do not echo the key back to the repair webview.
        return { success: true, updated: true };
      }
      return { success: false, error: 'Device not found in cloud account' };
    });
  }

  /**
   * v10.10.0 (L99): TCP probe - verify device_id + local_key actually open
   * a Tuya local connection before the device is created. 8000ms hard timeout (8s).
   * @param {{id:string, key:string, ip?:string, version:string}} cfg
   * @returns {Promise<{ok:boolean, reason?:string, ip?:string}>}
   */
  async _probeLocalKey(cfg) {
    return probeLocalCredentials(cfg, (...a) => this.log(...a));
  }
}

module.exports = TuyaLocalDriver;

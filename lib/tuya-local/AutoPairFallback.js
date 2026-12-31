'use strict';

/**
 * Forum 140352 #2384/#2390: one-click pairing returned zero devices although a
 * Tuya device was visible on the LAN. Fallbacks, in order:
 *  1. direct IoT cloud lookup of the devices discovered on the LAN;
 *  2. a previously saved Smart Life QR session.
 */
// Forum #2399: IoT login succeeded in Western Europe, but no device key was returned.
// The account may live in another data center (Dutch Tuya accounts are often in Central Europe).
async function findAlternateRegionKeys(alternate, lan, started) {
  const { normalizeLocalKey } = require('./UdpDiscoveryKeys');
  const list = await alternate.getDevicesWithLocalKeys();
  const cloud = list && list.success && Array.isArray(list.devices) ? list.devices : [];
  const keyed = cloud.filter((d) => d && d.id && normalizeLocalKey(d.local_key))
    .map((d) => ({ ...d, local_key: normalizeLocalKey(d.local_key) }));
  if (keyed.length || typeof alternate.getDeviceDetailsById !== 'function') {return keyed;}
  for (const d of lan.slice(0, 3)) {
    if (!d.id || Date.now() - started > 30000) {continue;}
    const detail = await alternate.getDeviceDetailsById(d.id);
    if (detail && normalizeLocalKey(detail.local_key)) {
      keyed.push({ ...detail, id: d.id, local_key: normalizeLocalKey(detail.local_key) });
    }
  }
  return keyed;
}

async function recoverAlternateRegion(driver, auth, devices, AuthClass) {
  if (!auth.autoRegion || !auth.accessId || !auth.accessKey || typeof AuthClass !== 'function') {return null;}
  try {
    const setting = driver.homey && driver.homey.settings && driver.homey.settings.get('tuya_cloud_auto_region');
    if (setting === false || setting === '0') {return null;}
  } catch (_e) { /* Use the driver's default when settings are unavailable. */ }
  const { REGION_FALLBACK_ORDER } = require('./TuyaAuthCatalog');
  const { matchCloudToLan } = require('./TuyaPairingOrchestrator');
  const sibling = { we: 'eu', eu: 'we', us: 'ue', ue: 'us' }[auth.region];
  const regions = [...new Set([sibling, ...REGION_FALLBACK_ORDER])].filter((r) => r && r !== auth.region);
  const started = Date.now();
  const lan = devices.filter((d) => d && d.discovered);
  for (const region of regions) {
    // WHY: bound fallback work so pairing still returns actionable guidance.
    if (Date.now() - started > 30000) {break;}
    try {
      const alternate = new AuthClass({ region, log: driver, autoRegion: false });
      const login = await alternate.loginWithApiKey(auth.accessId, auth.accessKey);
      if (!login || !login.success) {continue;}
      const keyed = await findAlternateRegionKeys(alternate, lan, started);
      if (keyed.length) {
        driver.log(`[TuyaLocal] one-click auto-pair: recovered ${keyed.length} device(s) in region ${region}`);
        return { auth: alternate, region, devices: matchCloudToLan(keyed, lan), count: keyed.length };
      }
    } catch (err) {
      driver.log(`[TuyaLocal] one-click region fallback ${region} failed:`, err && err.name ? err.name : 'error');
    }
  }
  return null;
}

async function recoverAutoPair(driver, auth, devRes, matched, AuthClass) {
  let devices = matched.devices || [];
  let result = matched;
  let region = auth.region;
  let current = auth;

  if (!devices.some((d) => d.local_key) && typeof auth.getDeviceDetailsById === 'function') {
    const recovered = new Map();
    const candidates = devices.filter((d) => d && d.id && !d.local_key).slice(0, 20);
    for (const d of candidates) {
      const detail = await auth.getDeviceDetailsById(d.id);
      if (detail && detail.local_key) {
        recovered.set(String(d.id), {
          ...d, ...detail,
          ip: d.ip || detail.ip,
          version: d.version,
          discovered: d.discovered,
          orphan_lan: false,
        });
      }
    }
    if (recovered.size) {
      devices = devices.map((d) => recovered.get(String(d.id)) || d);
      const known = new Set((devRes.devices || []).map((d) => String(d.id)));
      const added = [...recovered.keys()].filter((id) => !known.has(id)).length;
      result = { ...result, devices, cloud_count: (result.cloud_count || 0) + added };
      driver.log(`[TuyaLocal] one-click auto-pair: recovered ${  recovered.size  } device(s) by direct cloud lookup`);
    }
  }

  if (!devices.some((d) => d.local_key)) {
    const session = typeof driver._loadSharingSession === 'function' ? driver._loadSharingSession() : null;
    if (session) {
      try {
        const sharing = AuthClass.fromSharingSession(session, { log: driver });
        sharing.onSharingSessionUpdate = (sess) => driver._saveSharingSession(sess);
        const shared = await sharing.getDevicesWithLocalKeys();
        if (shared && shared.success && Array.isArray(shared.devices)) {
          const { matchCloudToLan } = require('./TuyaPairingOrchestrator');
          const lan = devices.filter((d) => d && d.discovered);
          const rematched = matchCloudToLan(shared.devices, lan);
          if (rematched.some((d) => d.local_key)) {
            current = sharing;
            devices = rematched;
            result = { ...result, devices, cloud_count: shared.devices.length };
            region = 'smartlife';
            driver.log(`[TuyaLocal] one-click auto-pair: Smart Life fallback returned ${  rematched.filter((d) => d.local_key).length  } device(s)`);
          }
        }
      } catch (err) {
        driver.log('[TuyaLocal] one-click Smart Life fallback failed:', err && err.name ? err.name : 'error');
      }
    }
  }

  if (!devices.some((d) => d.local_key)) {
    const alternate = await recoverAlternateRegion(driver, auth, devices, AuthClass);
    if (alternate) {
      current = alternate.auth;
      region = alternate.region;
      devices = alternate.devices;
      result = { ...result, devices, cloud_count: alternate.count };
    }
  }

  let message;
  if (!devices.some((d) => d.local_key)) {
    const trace = Array.isArray(auth._deviceListTrace) ? auth._deviceListTrace : devRes.trace || [];
    const codes = [...new Set(trace
      .map((t) => String(t).match(/=error:(-?\d+)$/))
      .filter(Boolean)
      .map((m) => m[1]))];
    message = `Tuya IoT Platform returned no device with a Local Key (region: ${  auth.region || 'eu'
       }${codes.length ? `, Tuya error: ${  codes.join('/')}` : ''  }). `
      + `Link your Smart Life account to the cloud project (Devices > Link App Account) in the same data center, `
      + `or use Smart Life Login below (QR scan).`;
  }
  return { auth: current, matched: { ...result, devices }, region, message };
}

module.exports = { recoverAutoPair };

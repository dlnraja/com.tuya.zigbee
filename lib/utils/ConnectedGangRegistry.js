'use strict';

/**
 * ConnectedGangRegistry (P3579) - siblings of one physical Zigbee node.
 *
 * Adapted (rewritten, not copied) from lib/connectedDevices.js in
 * github.com/gpmachado/com.gpm.novadigital (Gabriel Pedrosa Machado, MIT):
 * a multi-gang switch paired as EP1 main device + one Homey sub-device per gang
 * shares one zclNode; EP1 owns the device-wide settings (backlight, global
 * power-on 0x8002, indicator), siblings only own their endpoint.
 * Matching is by shared zclNode first (sub-devices may lack ieeeAddress), then
 * by ieeeAddress from getData(). Never logs or returns the address itself.
 */

function getNodeDevices(device) {
  if (!device || !device.driver || typeof device.driver.getDevices !== 'function') { return device ? [device] : []; }
  const myNode = device.zclNode;
  let myIeee = null;
  try { myIeee = (device.getData() || {}).ieeeAddress || null; } catch (_e) { myIeee = null; }
  let list = [];
  try { list = device.driver.getDevices() || []; } catch (_e) { list = []; }
  const out = list.filter((d) => {
    try {
      if (myNode) { return d.zclNode === myNode; }
      if (myIeee) { return (d.getData() || {}).ieeeAddress === myIeee; }
    } catch (_e) { /* skip */ }
    return false;
  });
  return out.length ? out : [device];
}

function isMainGang(device) {
  try { return !(device.getData() || {}).subDeviceId; } catch (_e) { return true; }
}

/** Copy device-wide setting values from the EP1 owner to its siblings (UI coherence only, no radio). */
async function mirrorToSiblings(device, patch) {
  if (!isMainGang(device) || !patch || typeof patch !== 'object') { return 0; }
  const sibs = getNodeDevices(device).filter((d) => d !== device);
  const res = await Promise.allSettled(sibs.map((d) => Promise.resolve(d.setSettings(patch))));
  return res.filter((r) => r.status === 'fulfilled').length;
}

module.exports = { getNodeDevices, isMainGang, mirrorToSiblings };

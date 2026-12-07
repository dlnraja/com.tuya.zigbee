'use strict';

/**
 * P3490 - exact-couple Tuya cover DP profiles (state / position / motor state / battery).
 *
 * Why: the generic curtain_motor / curtain_motor_shutter DP map reads DP3 as `dim`,
 * DP7 as an internal `position_reached`, DP8 as `moving`, DP9 as tilt and DP13 as the
 * only battery DP. On the couples below the Zigbee2MQTT converters (zhc) say something
 * else, so the position tile never followed the motor (or fed a tilt slider), the
 * motor-state DP never reached windowcoverings_state (no up / idle / down feedback)
 * and a battery on DP101 / DP103 was dropped.
 *
 * Sources, one per row (file in src/devices of Koenkk/zigbee-herdsman-converters,
 * model name as listed there; checked 2026-12-05 against master 8859089):
 *   tuya.ts   Koenkk and contributors  (TS0601_cover_3 .. _15, TS0301_cover_1 / _2, ZMP1 ...)
 *   moes.ts   Koenkk and contributors  (ADCBZI01, GM25TEQ-TYZ-2/25, FWJZCEH18A001)
 *   zemismart.ts, xenon.ts, nova_digital.ts  (ZM25RX-08/30, X7726, ZCMR-1)
 * tuya.valueConverter.motorState: opening = 0, closing = 1, stopped = 2.
 * Duplicate "position" DPs in a zhc row: the first listed one is the write (target)
 * DP, the other the reported (actual) DP.
 *
 * Exact mfr+pid only, never a manufacturer name alone. Additive: a DP whose current
 * mapping already targets the right capability is left untouched (same transform).
 * Inversion stays with the existing invert_position setting, read and write alike.
 *
 * P3495 additions (same sources, exact couples only):
 *   inv:true         zhc reads the position DPs through coverPositionInverted by default
 *                    (GM25TEQ-TYZ-2/25, moes.ts). Default at PAIRING only, see invertDefault().
 *   stateDp:2        YY-LT500 (tuya.ts): DP2 = state (coverAction 0 open / 1 stop / 2 close),
 *                    DP7 = position (write first, report), DP8 = position (report).
 *   batteryAlt:[..]  ZM25RX-08/30 (zemismart.ts): zhc maps DP13 and DP103 to battery; which one a
 *                    unit sends is not proven, so lib/covers/CoverAdaptiveDp.js locks it from frames.
 * P3532 (zhc 1ad0067, #14022 ZM25TQ): _TZE284_fzo2pocs always reads/writes the position through
 *   coverPositionInverted, _TZE200_fzo2pocs reports it as is, so only the _TZE284_ row carries inv:true.
 * Not covered on purpose: ADCBZI01 inversion (zhc inverts only the DP3 report, not the DP2 command,
 * so the symmetric invert flag would be wrong), the ZM25RX invert_cover enum swap (a zhc user option,
 * not a default), couples handled by their own device.js branch.
 * Standard capabilities only (HomeKit / Siri bridges): windowcoverings_set, windowcoverings_state, measure_battery.
 */

const PROFILES = {
  '_tz3210_rundhkxp|TS030F': {model:'ADCBZI01',src:'moes.ts',pos:[2,3],motorState:7},
  '_tz3210_sxtfesc6|TS030F': {model:'ADCBZI01',src:'moes.ts',pos:[2,3],motorState:7},
  '_tze200_2vfxweng|TS0601': {model:'TS0601_cover_10',src:'tuya.ts',pos:[2,3]},
  '_tze200_68nvbi09|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_68nvbio9|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_7eue9vhc|TS0601': {model:'ZM25RX-08/30',src:'zemismart.ts',pos:[2,3],motorState:7,batteryAlt:[13,103]},
  '_tze200_9p5xmj5r|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_9vpe3fl1|TS0601': {model:'TS0601_cover_8',src:'tuya.ts',pos:[2,3]},
  '_tze200_ax8a8ahx|TS0601': {model:'ZM79E-DT',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_ba69l9ol|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_bjzrowv2|TS0601': {model:'TS0601_cover_15',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_bv1jcqqu|TS0601': {model:'ZM25RX-08/30',src:'zemismart.ts',pos:[2,3],motorState:7,batteryAlt:[13,103]},
  '_tze200_cf1sl3tj|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_clm4gdw4|TS0601': {model:'TS0601_cover_10',src:'tuya.ts',pos:[2,3]},
  '_tze200_eevqq1uv|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_eqpaxqdv|TS0601': {model:'PIMS3028',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_fodv6bkr|TS0601': {model:'RM28-LE',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_fzo2pocs|TS0601': {model:'ZM25TQ',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_g5xqosu7|TS0601': {model:'TS0601_cover_8',src:'tuya.ts',pos:[2,3]},
  '_tze200_gnw1rril|TS0601': {model:'TS0601_cover_10',src:'tuya.ts',pos:[2,3]},
  '_tze200_libht6ua|TS0601': {model:'TS0601_cover_6',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze200_mlglxwp3|TS0601': {model:'TS0601_cover_12',src:'tuya.ts',pos:[2,3],motorState:7,battery:103},
  '_tze200_nw1r9hp6|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_p2qzzazi|TS0601': {model:'TS0601_cover_9',src:'tuya.ts',pos:[2,3],battery:101},
  '_tze200_pk0sfzvr|TS0601': {model:'WSER40',src:'tuya.ts',pos:[102,103]},
  '_tze200_pw7mji0l|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_sfqyhvpv|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_vexa5o82|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze200_a8z0g46u|TS0601': {model:'YY-LT500',src:'tuya.ts',pos:[7,8],stateDp:2},
  '_tze204_a8z0g46u|TS0601': {model:'YY-LT500',src:'tuya.ts',pos:[7,8],stateDp:2},
  '_tze200_xtrnjaoz|TS0601': {model:'GM25TEQ-TYZ-2/25',src:'moes.ts',pos:[9,8],inv:true},
  '_tze200_zvo63cmo|TS0601': {model:'TS0601_cover_7',src:'tuya.ts',pos:[2,3],battery:101},
  '_tze204_2rvvqjoa|TS0601': {model:'BX82-TYZ1',src:'tuya.ts',pos:[2,3]},
  '_tze204_bjzrowv2|TS0601': {model:'TS0601_cover_15',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze204_dqy15zxy|TS0601': {model:'ZCMR-1',src:'nova_digital.ts',pos:[2,3]},
  '_tze204_ejh6owwz|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze204_g5xqosu7|TS0601': {model:'TS0601_cover_8',src:'tuya.ts',pos:[2,3]},
  '_tze204_q9xty0ad|TS0601': {model:'_TZE204_q9xty0ad',src:'tuya.ts',pos:[9],motorState:3},
  '_tze204_tgl8i2np|TS0601': {model:'TS0601_cover_12',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze204_xtrnjaoz|TS0601': {model:'GM25TEQ-TYZ-2/25',src:'moes.ts',pos:[9,8],inv:true},
  '_tze210_m6lwazh9|TS0301': {model:'TS0301_cover_1',src:'tuya.ts',pos:[2,3]},
  '_tze210_xgzzuerd|TS0301': {model:'TS0301_cover_2',src:'tuya.ts',pos:[9,8],motorState:3},
  '_tze2841000000_u68q868h|TS0601': {model:'FWJZCEH18A001',src:'moes.ts',pos:[9,8]},
  '_tze284_2gi1hy8s|TS0601': {model:'MB60L-ZG-ZT-TY',src:'tuya.ts',pos:[9]},
  '_tze284_6hrnp30w|TS0601': {model:'ZMP1',src:'zemismart.ts',pos:[2,3],motorState:7},
  '_tze284_8whfphjv|TS0601': {model:'GM25TEQ-TYZ-2/25',src:'moes.ts',pos:[9,8],inv:true},
  '_tze284_a0hirjnh|TS0601': {model:'TS0601_cover_12',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze284_bjzrowv2|TS0601': {model:'TS0601_cover_15',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze284_clm4gdw4|TS0601': {model:'TS0601_cover_10',src:'tuya.ts',pos:[2,3]},
  '_tze284_fzo2pocs|TS0601': {model:'ZM25TQ',src:'tuya.ts',pos:[2,3],motorState:7,inv:true},
  '_tze284_hbjwgkdh|TS0601': {model:'X7726',src:'xenon.ts',pos:[2,3]},
  '_tze284_libht6ua|TS0601': {model:'TS0601_cover_6',src:'tuya.ts',pos:[2,3],motorState:7},
  '_tze284_n73badib|TS0601': {model:'TS0601_cover_3',src:'tuya.ts',pos:[2,3]},
  '_tze284_qoi1aqxg|TS0601': {model:'FWJZCEH18A001',src:'moes.ts',pos:[9,8]},
  '_tze284_r3szw0xr|TS0601': {model:'TS0601_cover_11',src:'tuya.ts',pos:[9,8],motorState:3},
  '_tze284_zofmmt9s|TS0601': {model:'ZSM-01',src:'tuya.ts',pos:[9,8]},
  '_tze28c1000000_alh14edn|TS0601': {model:'TS0601_cover_8',src:'tuya.ts',pos:[2,3]},
};

function _key(mfr, pid) {
  return `${String(mfr || '').trim().toLowerCase()}|${String(pid || '').trim().toUpperCase()}`;
}

/** @returns {{model:string,src:string,pos:number[],motorState?:number,battery?:number}|null} */
function profileFor(mfr, pid) {
  return PROFILES[_key(mfr, pid)] || null;
}

/** zhc tuya.valueConverter.motorState -> Homey windowcoverings_state. Never null. */
function workStateToHomey(v) {
  if (v === 0 || v === 'opening') {return 'up';}
  if (v === 1 || v === 'closing') {return 'down';}
  return 'idle';
}

/** zhc tuya.valueConverter.coverAction (0 open, 1 stop, 2 close) -> Homey windowcoverings_state. Never null. */
function coverActionToHomey(v) {
  if (v === 0 || v === 'open' || v === 'OPEN') {return 'up';}
  if (v === 2 || v === 'close' || v === 'CLOSE') {return 'down';}
  return 'idle';
}

/** DP carrying the state when it is not DP1 (YY-LT500: DP2), else null. */
function stateDpFor(mfr, pid) {
  const p = profileFor(mfr, pid);
  return p && p.stateDp ? p.stateDp : null;
}

/** True when zhc inverts the position DPs of this exact couple by default (applied at pairing only). */
function invertDefault(mfr, pid) {
  const p = profileFor(mfr, pid);
  return !!(p && p.inv === true);
}

/** Candidate battery DPs that need the runtime lock (ZM25RX), or null. */
function batteryCandidates(mfr, pid) {
  const p = profileFor(mfr, pid);
  return p && Array.isArray(p.batteryAlt) && p.batteryAlt.length > 1 ? p.batteryAlt.slice() : null;
}

/** DP the position target is written to when it is not the generic DP2, else null. */
function writePositionDp(mfr, pid) {
  const p = profileFor(mfr, pid);
  return p && p.pos.length && p.pos[0] !== 2 ? p.pos[0] : null;
}

/** { setDp, actualDp } of a profile, or null. */
function positionDps(mfr, pid) {
  const p = profileFor(mfr, pid);
  if (!p || !p.pos.length) {return null;}
  return { setDp: p.pos[0], actualDp: p.pos.length > 1 ? p.pos[1] : p.pos[0] };
}

/**
 * Overlay the profile on a generic DP map. Returns the same object when the couple has
 * no profile or nothing needs to change.
 */
function applyCoverCoupleProfile(map, mfr, pid) {
  const p = profileFor(mfr, pid);
  if (!p || !map) {return map;}
  const out = { ...map };
  let changed = false;
  const dps = positionDps(mfr, pid);
  for (const dp of p.pos) {
    const cur = out[dp];
    if (cur && cur.capability === 'windowcoverings_set') {continue;}
    out[dp] = {
      capability: 'windowcoverings_set',
      divisor: 100,
      coverPosition: true,
      role: dp === dps.actualDp ? 'actual' : 'target',
    };
    changed = true;
  }
  if (p.motorState) {
    const cur = out[p.motorState];
    if (!cur || cur.capability !== 'windowcoverings_state') {
      out[p.motorState] = { capability: 'windowcoverings_state', role: 'work_state', transform: workStateToHomey };
      changed = true;
    }
  }
  if (p.stateDp) {
    const cur = out[p.stateDp];
    if (!cur || cur.capability !== 'windowcoverings_state') {
      out[p.stateDp] = { capability: 'windowcoverings_state', role: 'command_state', transform: coverActionToHomey };
      changed = true;
    }
  }
  if (Array.isArray(p.batteryAlt)) {
    for (const dp of p.batteryAlt) {
      const cur = out[dp];
      if (!cur || cur.capability !== 'measure_battery') {
        out[dp] = { capability: 'measure_battery', divisor: 1, adaptiveBattery: true };
        changed = true;
      } else if (!cur.adaptiveBattery) {
        out[dp] = { ...cur, adaptiveBattery: true }; // same mapping, now behind the runtime lock
        changed = true;
      }
    }
  }
  if (p.battery) {
    const cur = out[p.battery];
    if (!cur || cur.capability !== 'measure_battery') {
      out[p.battery] = { capability: 'measure_battery', divisor: 1 };
      changed = true;
    }
  }
  return changed ? out : map;
}

module.exports = {
  PROFILES, profileFor, workStateToHomey, coverActionToHomey, stateDpFor, invertDefault, batteryCandidates,
  writePositionDp, positionDps, applyCoverCoupleProfile,
};

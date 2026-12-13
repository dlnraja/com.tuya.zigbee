'use strict';

/**
 * HardwareDetectionShim - Runtime hardware detection & capability correction
 * 
 * Détecte le hardware réel d'un device et corrige automatiquement les capabilities
 * si le driver assigné ne correspond pas au hardware.
 * 
 * Cas d'usage:
 * - USB outlet assigné à switch_basic_2gang -> détecte USB + ajoute voltage/current
 * - Switch assigné à USB outlet -> détecte switch (advisory only, nothing removed)
 * - Device avec Tuya EF00 mal détecté -> ajoute DP capabilities
 * 
 * Évite le re-pairing pour l'utilisateur!
 *
 * P3290 (L-P3290-01): additive-only. Capabilities may be added at runtime, never removed or
 * renamed, because removal deletes the user's flows and insights. Remove/rename findings
 * are kept as 'advisory' corrections: logged for diagnostics, never applied.
 */

class HardwareDetectionShim {
  
  constructor(device) {
    this.device = device;
    this.log = device.log.bind(device);
    this.error = device.error.bind(device);
  }
  
  /**
   * Détecte le hardware réel et corrige les capabilities si nécessaire
   */
  async detectAndCorrect(zclNode) {
    this.log('[SHIM] [SCAN] Hardware detection started...');
    
    try {
      const detection = await this.detectHardware(zclNode);
      this.log('[SHIM] [STAT] Detection results:', JSON.stringify(detection, null, 2));
      
      const corrections = await this.calculateCorrections(detection);
      
      if (corrections.length > 0) {
        this.log(`[SHIM] [FIX] Applying ${corrections.length} corrections...`);
        await this.applyCorrections(corrections);
        this.log('[SHIM] [OK] Hardware corrections applied');
        return true;
      } else {
        this.log('[SHIM] [OK] Hardware matches driver - no corrections needed');
        return false;
      }
      
    } catch (err) {
      this.error('[SHIM] [ERR] Detection failed:', err);
      return false;
    }
  }
  
  /**
   * Détecte le hardware réel du device
   */
  async detectHardware(zclNode) {
    const detection = {
      deviceType: 'unknown',
      powerSource: 'unknown',
      hasUSB: false,
      hasTuyaEF00: false,
      tuyaDPs: [],
      endpoints: [],
      clusters: {},
      features: [],
    };
    
    // 1. Detect endpoints
    if (zclNode && zclNode.endpoints) {
      detection.endpoints = Object.keys(zclNode.endpoints)
        .filter(ep => ep !== 'getDeviceEndpoint')
        .map(ep => parseInt(ep));
      
      this.log(`[SHIM] Found ${detection.endpoints.length} endpoints`);
    }
    
    // 2. Detect power source
    try {
      const endpoint1 = zclNode?.endpoints?.[1];
      if (endpoint1?.clusters?.powerConfiguration) {
        const powerData = await endpoint1.clusters.powerConfiguration
          .readAttributes(['powerSource'])
          .catch(() => null);
        
        if (powerData && powerData.powerSource) {
          const ps = powerData.powerSource.toString().toLowerCase();
          if (ps.includes('mains') || ps.includes('dc') || ps.includes('ac')) {
            detection.powerSource = 'AC';
          } else if (ps.includes('battery')) {
            detection.powerSource = 'BATTERY';
          }
        }
      }
    } catch (err) {
      // Fallback: check if device is router (= AC powered)
      if (this.device.getData && this.device.getData().zb_device_type === 'router') {
        detection.powerSource = 'AC';
      }
    }
    
    this.log(`[SHIM] Power source: ${detection.powerSource}`);
    
    // 3. Detect Tuya EF00
    for (const epId of detection.endpoints) {
      const endpoint = zclNode.endpoints[epId];
      if (endpoint?.clusters) {
        const hasTuya = endpoint.clusters.tuya || 
                       endpoint.clusters.tuyaManufacturerCluster || 
                       endpoint.clusters[0xEF00];
        
        // WHY(P3579): on TS000x/_TZ3000 ZCL switches the 61184 object is the manifest stub, not the device
        let ef00Stub = false;
        try {
          const ipd = require('./IntelligentProtocolDetect');
          const d = this.device;
          const ds = (d && typeof d.getSettings === 'function' && d.getSettings()) || {};
          const dd = (d && typeof d.getData === 'function' && d.getData()) || {};
          const pid = ds.zb_model_id || dd.productId || zclNode?.modelId || '';
          const mfr = ds.zb_manufacturer_name || dd.manufacturerName || zclNode?.manufacturerName || '';
          ef00Stub = ipd.isStandardZclSwitchModel(pid) && ipd.isZclSwitchManufacturerFamily(mfr) && !(d && d._ef00RxSeenAt);
        } catch (_e) { /* soft */ }
        if (hasTuya && ef00Stub) {
          this.log(`[SHIM] 0xEF00 object on endpoint ${epId} ignored (TS000x ZCL switch, manifest stub - P3579)`);
        } else if (hasTuya) {
          detection.hasTuyaEF00 = true;
          this.log(`[SHIM] Tuya EF00 detected on endpoint ${epId}`);
        }
        
        // Store all clusters
        const clusterNames = Object.keys(endpoint.clusters)
          .filter(c => c !== 'getClusterById' && c !== 'bind' && c !== 'unbind');
        
        detection.clusters[epId] = clusterNames;
      }
    }
    
    // 4. Detect USB outlet features (voltage, current, LED)
    if (detection.hasTuyaEF00) {
      // Try to read Tuya DPs to detect USB outlet
      try {
        const tuyaManager = this.device.tuyaEF00Manager;
        if (tuyaManager) {
          // Check for USB-specific DPs
          const usbDPs = [16, 17, 20]; // LED, Voltage, Current
          
          for (const dp of usbDPs) {
            // Check if DP exists (we can't read directly, but we can check settings)
            const settings = this.device.getSettings();
            if (settings && settings.tuya_dp_configuration) {
              const dpConfig = JSON.parse(settings.tuya_dp_configuration || '{}');
              if (dpConfig[dp]) {
                detection.tuyaDPs.push(dp);
              }
            }
          }
          
          if (detection.tuyaDPs.includes(17) || detection.tuyaDPs.includes(20)) {
            detection.hasUSB = true;
            detection.deviceType = 'usb_outlet';
            detection.features.push('measure_voltage', 'measure_current');
          }
          
          if (detection.tuyaDPs.includes(16)) {
            detection.features.push('led_mode');
          }
        }
      } catch (err) {
        this.log('[SHIM] Could not detect USB DPs:', err.message);
      }
    }
    
    // 5. Detect device type from clusters
    if (!detection.hasUSB) {
      // Check for electrical measurement cluster (plugs/outlets)
      for (const clusters of Object.values(detection.clusters)) {
        if (clusters.includes('electricalMeasurement') || 
            clusters.includes('haElectricalMeasurement') ||
            clusters.includes('metering')) {
          detection.deviceType = 'outlet_with_metering';
          detection.features.push('measure_power', 'meter_power');
        }
        
        if (clusters.includes('onOff')) {
          if (!detection.deviceType.includes('outlet')) {
            detection.deviceType = 'switch';
          }
        }
      }
    }
    
    // 6. Detect multi-endpoint switches
    const onOffEndpoints = detection.endpoints.filter(ep => {
      const clusters = detection.clusters[ep] || [];
      return clusters.includes('onOff');
    });
    
    if (onOffEndpoints.length > 1) {
      detection.deviceType = `switch_${onOffEndpoints.length}gang`;
      detection.features.push('multi_endpoint');
    }
    
    return detection;
  }
  
  /**
   * Calculate corrections needed based on detection
   */
  async calculateCorrections(detection) {
    const corrections = [];
    const currentCapabilities = this.device.getCapabilities();
    const driverId = this.device.driver?.id || 'unknown';
    
    this.log(`[SHIM] Current driver: ${driverId}`);
    this.log('[SHIM] Current capabilities:', currentCapabilities);
    
    // Correction 1: battery on an AC device (advisory only, P3290 additive-only)
    if (detection.powerSource === 'AC' && currentCapabilities.includes('measure_battery')) {
      corrections.push({
        type: 'advisory',
        capability: 'measure_battery',
        reason: 'AC-powered device has battery capability (kept: additive-only)',
      });
    }
    
    // Correction 2: Add USB outlet features if detected
    if (detection.hasUSB) {
      if (!currentCapabilities.includes('measure_voltage')) {
        corrections.push({
          type: 'add',
          capability: 'measure_voltage',
          reason: 'USB outlet detected (DP 17)',
        });
      }
      
      if (!currentCapabilities.includes('measure_current')) {
        corrections.push({
          type: 'add',
          capability: 'measure_current',
          reason: 'USB outlet detected (DP 20)',
        });
      }
      
      if (detection.tuyaDPs.includes(16) && !currentCapabilities.includes('led_mode')) {
        corrections.push({
          type: 'add',
          capability: 'led_mode',
          reason: 'USB outlet with LED control (DP 16)',
        });
      }
      
      // onoff.button2 on a USB outlet: advisory only, no rename (P3290 additive-only)
      if (currentCapabilities.includes('onoff.button2') && !currentCapabilities.includes('onoff.usb2')) {
        corrections.push({
          type: 'advisory',
          capability: 'onoff.button2',
          reason: 'USB outlet would use onoff.usb2 (kept onoff.button2: additive-only)',
        });
      }
    }
    
    // Correction 3: USB features without USB DPs (advisory only, P3290 additive-only)
    if (!detection.hasUSB && driverId.includes('usb')) {
      if (currentCapabilities.includes('measure_voltage')) {
        corrections.push({
          type: 'advisory',
          capability: 'measure_voltage',
          reason: 'No voltage DP detected yet (kept: additive-only)',
        });
      }
      
      if (currentCapabilities.includes('measure_current')) {
        corrections.push({
          type: 'advisory',
          capability: 'measure_current',
          reason: 'No current DP detected yet (kept: additive-only)',
        });
      }
    }
    
    // Correction 4: Add Tuya DP pool if EF00 detected
    if (detection.hasTuyaEF00) {
      for (let i = 1; i <= 12; i++) {
        const dpCap = `tuya_dp_${i}`;
        if (!currentCapabilities.includes(dpCap)) {
          corrections.push({
            type: 'add',
            capability: dpCap,
            reason: 'Tuya EF00 device - add DP pool',
            silent: true, // Don't log each DP add
          });
        }
      }
    }
    
    return corrections;
  }
  
  /**
   * Apply corrections
   */
  async applyCorrections(corrections) {
    for (const correction of corrections) {
      if (correction.silent) {continue;} // Skip logging for silent corrections
      
      this.log(`[SHIM] ${correction.type.toUpperCase()}: ${correction.capability || `${correction.from} -> ${correction.to}`}`);
      this.log(`[SHIM]   Reason: ${correction.reason}`);
      
      try {
        if (correction.type === 'add') {
          await this.device.addCapability(correction.capability);
          this.log(`[SHIM] [OK] Added: ${correction.capability}`);
          
        } else {
          // P3290 additive-only: remove/rename/advisory are never applied on a live device.
          this.log(`[SHIM] [SKIP] Not applied (additive-only): ${correction.type}`);
        }
        
      } catch (err) {
        this.error('[SHIM] [ERR] Failed to apply correction:', err.message);
      }
    }
    
    // Apply silent corrections (DP pool)
    const silentCorrections = corrections.filter(c => c.silent);
    if (silentCorrections.length > 0) {
      this.log(`[SHIM] Adding ${silentCorrections.length} DP pool capabilities...`);
      for (const correction of silentCorrections) {
        try {
          await this.device.addCapability(correction.capability);
        } catch (err) {
          // Ignore errors for DP pool (might already exist)
        }
      }
      this.log('[SHIM] [OK] DP pool capabilities added');
    }
  }
}

module.exports = HardwareDetectionShim;

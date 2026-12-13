'use strict';
const { safeDivide, safeMultiply, safeParse } = require('./utils/tuyaUtils.js');


const { ZigBeeDevice } = require('homey-zigbeedriver');
const SmartDriverAdaptation = require('./managers/SmartDriverAdaptation');
const ExoticQuirkEngine = require('./zigbee/ExoticQuirkEngine');
const DiagnosticLogsCollector = require('./diagnostics/DiagnosticLogsCollector');
const UnifiedBatteryHandler = require('./battery/UnifiedBatteryHandler');
const SmartEnergyManager = require('./managers/SmartEnergyManager');
const UnknownClusterHandler = require('./clusters/UnknownClusterHandler');
const TuyaUniversalBridge = require('./TuyaUniversalBridge');
const { trackTx, trackRx } = require('./utils/UniversalThrottleManager');
const IntelligentFrameAnalyzer = require('./zigbee/IntelligentFrameAnalyzer');
const AdaptiveLightingManager = require('./managers/AdaptiveLightingManager');
const ManufacturerFeatureMapper = require('./zigbee/ManufacturerFeatureMapper');
const SmartGestureEngine = require('./zigbee/SmartGestureEngine');
const VirtualEnergyManager = require('./managers/VirtualEnergyManager');
const UniversalFlowCardManager = require('./managers/UniversalFlowCardManager');
// v9.0.240 (P58): safeSetCapabilityValue / smartCap are installed globally in
// app.js on the root ZigBeeDevice - every base class inherits the methods.

// v7.0.51: Radio Sensing Calibration (Motion detection via LQI fluctuation)
const SENSING_THRESHOLD = 20; // LQI variation to trigger presence
const SENSING_WINDOW_SIZE = 5; // Samples to compare

// v7.0.23: Sequence correlation window for cross-protocol deduplication
const CORRELATION_WINDOW_MS = 1000;

/**
 * UniversalZigbeeDevice - The master class for ANY Zigbee device
 * Handlers: Native ZCL, Custom Clusters, and Tuya DP
 */

const ZigBeeDeviceWithDiagnostics = DiagnosticLogsCollector(ZigBeeDevice);

class UniversalZigbeeDevice extends ZigBeeDeviceWithDiagnostics {

  async onNodeInit() {
    try { require('./metering/EstimatedMeteringFleet').installLater(this); } catch (_e) { /* P3593 estimated metering fallback, optional */ }
    this.log(`[UNIVERSAL] Initializing: ${this.getName()}`);

    // Standard Zigbee Info
    this.printNode();

    // 1. SCAN AND BIND ALL CLUSTERS (Standard & Manufacturer)
    await this.scanClusters();

    // 2. RUN INTELLIGENT ADAPTATION (Identification & Capability Mapping)
    await this.runIntelligentAdaptation();

    // 3. INIT SUB-MANAGERS
    await this.initManagers();

    // 4. SETUP PERMISSIVE DATA BRIDGE
    await this.initUniversalBridge();

    // 5. TRAFFIC MONITORING & DEEP INTERPRETATION
    this.frameAnalyzer = new IntelligentFrameAnalyzer(this);
    this._setupRawFrameFallback();

    // 6. BRAND HANDSHAKES (Exotic protocols)
    const { ExoticQuirkEngine } = require('./zigbee/ExoticQuirkEngine');
    await ExoticQuirkEngine.runHandshake(this).catch(e => this.log(` [QUIRK-INIT] Failed: ${e.message}`));

    // 7. HIGH-END FEATURES (Adaptive Lighting & Sensing)
    this.adaptiveLighting = new AdaptiveLightingManager(this);
    await this.adaptiveLighting.init();
    
    // 8. SMART GESTURES (Clicks, Holds, Multi-clicks)
    this.gestureEngine = new SmartGestureEngine(this);

    // 9. VIRTUAL ENERGY COMPENSATION (Algorithmic Monitoring)
    this.virtualEnergy = new VirtualEnergyManager(this);
    await this.virtualEnergy.init();

    // 10. UNIVERSAL FLOW CARDS (Smarter Triggers)
    this.flowCards = new UniversalFlowCardManager(this);
    await this.flowCards.init();

    // 11. HIGH-PERFORMANCE CACHE (Fast-path for frequent frames)
    this._decoderCache = new Map();

    // 12. DEEP SLEEP RECOVERY (Resilience)
    if (this.node) {
      this.node.on('endDeviceAnnounce', () => {
        this.log('[UNIVERSAL] [SYNC] Device woke up (EndDeviceAnnounce)! Re-applying critical configs.');
        this._onDeviceWakeup();
      });
    }
  }

  async _onDeviceWakeup() {
    // Re-init configs that might be lost during deep sleep or battery swap
    try {
      if (this.smartEnergy && typeof this.smartEnergy.init === 'function') {
         await this.smartEnergy.init().catch(() => {});
      }
      
      // Quirks specific recovery: TS004F Scene Mode
      const modelId = this.getSetting('zb_model_id') || '';
      if (modelId === 'TS004F') {
         this.log('[WAKEUP] Re-sending Tuya Scene Mode config...');
         const basic = this.getSafeCluster(0x0000, 1);
         if (basic && typeof basic.writeAttributes === 'function') {
            await basic.writeAttributes({ 0x8004: 1 }).catch(() => {});
         }
      }
    } catch(e) {
      this.log('[WAKEUP] Error during wakeup recovery:', e.message);
    }
  }

  /**
   * Scan and bind clusters dynamically
   */
  async scanClusters() {
    try {
      await this.waitForZclNode(5000);
      const bound = UnknownClusterHandler.scanAndBind(this.zclNode, this);
      if (bound.length > 0) {
        this.log(` [SCAN] Bound ${bound.length} clusters dynamically`);
      }
    } catch (err) {
      this.log(` [SCAN] Error: ${err.message}`);
    }
  }

  /**
   * Intelligent Adaptation  Uses SmartDriverAdaptation to bridge clusters to capabilities
   */
  async runIntelligentAdaptation() {
    try {
      // P2502: same BootBudget defer as TuyaZigbeeDevice (Peter OOM complementary)
      try {
        const BootBudget = require('./performance/BootBudget');
        if (BootBudget.isHeapCritical() || !BootBudget.shouldStartHeavyFeatures()) {
          this.log(`[ADAPT] Deferred (heap ${BootBudget.heapUsedMb()}MB) - P2502`);
          return;
        }
      } catch (_e) { /* optional */ }

      await this.waitForZclNode();
      this.smartAdaptation = new SmartDriverAdaptation(this);
      const result = await this.smartAdaptation.analyzeAndAdapt();
      this.log('[ADAPT] Result:', result.success ? 'SUCCESS' : 'PARTIAL');
      
      // NEW: Trigger dynamic capability configuration for Universal driver
      if (result.success && result.realCapabilities) {
        await this.autoConfigureCapabilities(result.realCapabilities);
      }
    } catch (err) {
      this.error('[ADAPT] Failed:', err.message);
    }
  }

  async initManagers() {
    try {
      // WHY(P2673 Bastien-first): profile energy before SmartEnergy audit
      try {
        const IntelligentEnergyAdapter = require('./energy/IntelligentEnergyAdapter');
        await IntelligentEnergyAdapter.apply(this);
      } catch (e) {
        this.log(`[P2673] IntelligentEnergyAdapter soft-fail: ${e.message}`);
      }

      this.smartBattery = new UnifiedBatteryHandler(this);
      await this.smartBattery.init();

      this.smartEnergy = new SmartEnergyManager(this);
      await this.smartEnergy.init();
    } catch (err) {
       this.log(` [MANAGERS] Init error: ${err.message}`);
    }
  }

  async initUniversalBridge() {
    try {
      this._universalBridge = new TuyaUniversalBridge(this);
      await this._universalBridge.init();
    } catch (e) {
      this.log(`[BRIDGE] Init error: ${  e.message}`);
    }
  }

  /**
   * WHY(P2284): append-only wrapHandleFrame - never blind-overwrite or early-return
   * without forwarding (orphans Physical 0xFD / IO EF00 / BoundCluster).
   */
  _setupRawFrameFallback() {
    if (!this.node || this.node._rawFrameFallbackInjected) {return;}

    const { wrapHandleFrame } = require('./utils/BidirectionalButtonState');
    const self = this;
    wrapHandleFrame(this.node, 'universal-zigbee-l0', async (args, next) => {
      const endpointId = args[0];
      const clusterId = args[1];
      const frame = args[2];
      const meta = args[3];
      let decoded = null;

      try {
        if (self.frameAnalyzer) {
          try {
            decoded = await self.frameAnalyzer.parse(endpointId, clusterId, frame, meta);
            if (decoded) {
              const cacheKey = `${decoded.clusterId}_${decoded.commandId}`;
              let skipDeep = false;
              if (self._decoderCache?.has(cacheKey)) {
                if (self._decoderCache.get(cacheKey) === 'SKIP') {skipDeep = true;}
              }
              if (!skipDeep) {
                const correlationKey = `${decoded.type}_${decoded.seqNum}_${decoded.endpoint}`;
                if (!self._isDuplicateCorrelation?.(correlationKey)) {
                  if (meta && meta.lqi) {self._processRadioSensing?.(meta.lqi);}
                  await self._dynamicallyEnrichCapabilities?.(decoded);
                  if (decoded.commandName === 'onOff' || decoded.isClick) {
                    self.gestureEngine?.process?.(
                      'zcl',
                      decoded.commandName === 'onOff' ? 'click' : decoded.type,
                      decoded.seqNum,
                    );
                  }
                  self.emit('zigbee_message', decoded);
                }
              }
            }
          } catch (e) {
            self.log(` [DEEP-PARSER] Error: ${e.message}`);
          }
        }

        if (typeof self.onZigBeeMessage === 'function') {
          try {
            if (decoded && decoded.attributes) {
              decoded.attributes.forEach((attr) => self._trackCapabilityActivity?.(attr));
            }
            self.onZigBeeMessage(endpointId, clusterId, frame, meta);
          } catch (e) {
            self.log(` [RX] Error calling onZigBeeMessage: ${e.message}`);
          }
        }

        self.trackIncomingReport?.();
      } catch (e) {
        self.log(` [L0] universal wrap error: ${e.message}`);
      }

      return next(...args);
    });

    this.node._rawFrameFallbackInjected = true;
  }

  /**
   * Wait for ZCL node to be ready
   */
  async waitForZclNode(maxWaitMs = 15000) {
    const startTime = Date.now();
    while (!this.zclNode && Date.now() - startTime < maxWaitMs) {
      await new Promise(resolve => this.homey.setTimeout(resolve, 500));
    }
    if (!this.zclNode) {throw new Error(`ZCL Node not ready after ${maxWaitMs}ms`);}
    return this.zclNode;
  }

  /**
   * Traffic counters
   */
  trackIncomingReport() {
    trackRx(this.getData().id);
  }

  /**
   * Auto-configure reporting and listeners for all detected capabilities
   */
  async autoConfigureCapabilities(realCapabilities) {
    this.log(' [UNIVERSAL] Configuring dynamic reporting & listeners...');
    
    for (const cap of realCapabilities.required) {
      if (!this.hasCapability(cap)) {continue;}
      
      try {
        // Dynamic mapping based on cluster analysis
        const mapping = this.smartAdaptation.getCapabilityMapping(cap);
        if (mapping && mapping.cluster) {
          this.log(`    Binding ${cap} to cluster ${mapping.cluster}`);
          
          // 1. Configure Reporting (SDK3 Standard)
          if (mapping.reportable) {
            const clusterObj = this.getSafeCluster(mapping.cluster, mapping.endpoint || 1);
            if (clusterObj) {
              await this.configureAttributeReporting([{
                endpoint: mapping.endpoint || 1,
                cluster: mapping.cluster,
                attribute: mapping.attribute,
                minInterval: 60,
                maxInterval: 3600,
                minChange: mapping.minChange || 1
              }]).catch(e => this.log(` [REPORT] ${cap} config failed: ${e.message}`));
            } else {
              this.log(` [REPORT] Skip ${cap} - cluster ${mapping.cluster} not found (raw check failed)`);
            }
          }
          
          // 2. Register Report Listener
          this.registerCapabilityListener(cap, async (value) => {
            if (mapping.setCommand) {
              return await mapping.setCommand(value);
            }
            return value;
          });
          
          // 3. Setup incoming data handler
          if (mapping.cluster && mapping.attribute) {
             // Handle via onZigBeeMessage or built-in handlers
          }
        }
      } catch (err) {
        this.error(` [INIT] Failed to configure ${cap}: ${err.message}`);
      }
    }
  }

  // Capability Helpers
  async safeSetCapabilityValue(capability, value) {
    try {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch(() => {});
      }
      if (this.hasCapability(capability)) {
        await this.setCapabilityValue(capability, value);
        return true;
      }
    } catch (err) {
      this.log(` [CAP] Set ${capability}=${value} failed: ${err.message}`);
    }
    return false;
  }

  /**
   * getSafeCluster - Defensive cluster retrieval with raw ID fallback
   */
  getSafeCluster(clusterId, endpointId = 1) {
    // P3368 WHY: lib/Util.js never exported getSafeCluster, so this threw a
    // TypeError and universal_zigbee / bulb_rgbw_universal never configured
    // reporting for their mapped capabilities. Resolve the cluster object by
    // name or numeric id on the endpoint; null when absent (no throw).
    try {
      const ep = this.zclNode && this.zclNode.endpoints && this.zclNode.endpoints[endpointId];
      const clusters = ep && ep.clusters;
      if (!clusters) {return null;}
      if (typeof clusterId === 'string') {return clusters[clusterId] || null;}
      if (clusters[clusterId]) {return clusters[clusterId];}
      const { CLUSTER } = require('zigbee-clusters');
      for (const def of Object.values(CLUSTER || {})) {
        if (def && def.ID === clusterId && clusters[def.NAME]) {return clusters[def.NAME];}
      }
      for (const c of Object.values(clusters)) {
        const id = c && c.constructor && c.constructor.ID;
        if (id === clusterId) {return c;}
      }
      return null;
    } catch (_e) {
      return null;
    }
  }

  /**
   * sendRawFrame - Directly send a native Zigbee frame (Buffer) to an safeDivide(endpoint, cluster)
   */
  async sendRawFrame(endpointId, clusterId, frame) {
    try {
      if (!this.node) {throw new Error('Zigbee node not available');}
      const data = Buffer.from(frame);
      this.log(`[TX-RAW] EP=${endpointId} CL=0x${clusterId.toString(16)} DATA=${data.toString('hex')}`);
      this.frameAnalyzer?.recordTx?.(endpointId, clusterId, { payload: data }, { source: 'send_raw_frame' });
      return await this.node.sendFrame(endpointId, clusterId, data);
    } catch (e) {
      this.error(` [TX-RAW] Failed: ${e.message}`);
      return false;
    }
  }

  _isDuplicateCorrelation(key) {
    this._recentCorrelations = this._recentCorrelations || new Map();
    const now = Date.now();
    if (this._recentCorrelations.has(key)) {
      if (now - this._recentCorrelations.get(key) < CORRELATION_WINDOW_MS) {return true;}
    }
    this._recentCorrelations.set(key, now);
    
    // Cleanup old entries periodically
    if (this._recentCorrelations.size > 50) {
      for (const [k, ts] of this._recentCorrelations.entries()) {
        if (now - ts > CORRELATION_WINDOW_MS) {this._recentCorrelations.delete(k);}
      }
    }
    return false;
  }

  /**
   * _processRadioSensing - Analyze LQI fluctuations for presence detection
   */
  _processRadioSensing(lqi) {
    if (!this.getSetting('zigbee_sensing_enabled')) {return;}
    
    this._lqiBuffer = this._lqiBuffer || [];
    this._lqiBuffer.push(lqi);
    if (this._lqiBuffer.length > SENSING_WINDOW_SIZE) {this._lqiBuffer.shift();}
    
    if (this._lqiBuffer.length === SENSING_WINDOW_SIZE) {
       const avg = this._lqiBuffer.reduce((a, b) => a + b,0, SENSING_WINDOW_SIZE);
       const diff = Math.abs(lqi - avg);
       
       if (diff > SENSING_THRESHOLD) {
          if (!this.hasCapability('sensor_presence')) {
             this.log(` [SENSING] RF interference detected - Adding Presence Capability`);
             this.addCapability('sensor_presence').catch(() => {});
          }
          this.setCapabilityValue('sensor_presence', true).catch(() => {});
          
          // Auto-reset presence after 1 minute of stable LQI
          if (this._sensingTimer) {clearTimeout(this._sensingTimer);}
          this._sensingTimer = this.homey.setTimeout(() => {
            if (this._destroyed) {return;}
             this.setCapabilityValue('sensor_presence', false).catch(() => {});
          }, 60000);
       }
    }
  }

  /**
   * _trackCapabilityActivity - Update last-seen timestamp for persistence
   */
  _trackCapabilityActivity(decodedAttr) {
     this._capActivity = this._capActivity || new Map();
     this._capActivity.set(decodedAttr.idHex || decodedAttr.id, Date.now());
  }

  /**
   * _cleanupStaleCapabilities - Remove capabilities with no data for long periods
   */
  async _cleanupStaleCapabilities() {
    const STALE_PERIOD =safeMultiply(7, 24) * 60 * 60 * 1000; // 7 days
    const now = Date.now();
    this._capActivity = this._capActivity || new Map();
    
    // This would ideally check against the mappings in _dynamicallyEnrichCapabilities
    // For now, it tracks activity per cluster attribute ID
  }

  /**
   * _dynamicallyEnrichCapabilities - Add capabilities in real-time based on discovered data
   */
  async _dynamicallyEnrichCapabilities(decoded) {
    try {
      // Logic inspired by z2m: if we see an unknown cluster reporting data, add the matched capability
      const mappings = {
        'onOff': 'onoff',
        'levelControl': 'dim',
        'msTemperatureMeasurement': 'measure_temperature',
        'msRelativeHumidity': 'measure_humidity',
        'msIlluminanceMeasurement': 'measure_luminance',
        'ssIasZone': 'alarm_contact',
        'genPowerCfg': 'measure_battery',
        'legrand_mode': 'legrand_mode' // Discovered custom
      };

      const clusterSelector = decoded.clusterHex || `0x${decoded.clusterId?.toString(16)}`;const targetCap = mappings[decoded.commandName] || mappings[clusterSelector];
      
      if (targetCap && !this.hasCapability(targetCap)) {
        this.log(` [ENRICH] Discovered missing capability: ${targetCap} (via ${clusterSelector})`);
        await this.addCapability(targetCap).catch(() => {});
      }
    } catch (e) {
      this.log?.('[ENRICH] Dynamic capability enrichment failed:', e.message);
    }
  }

  /**
   * --- FLOW CARD DYNAMIC HANDLERS ---
   * Implements support for all new features (Adaptive Lighting, Quirk Handshakes, etc.)
   */
  async onFlowActionSetAdaptiveLighting(args) {
    if (this.adaptiveLighting) {
      if (args.enabled) {this.adaptiveLighting.start();}
      else {this.adaptiveLighting.stop();}
      return true;
    }
    return false;
  }

  async onFlowActionRunQuirkHandshake() {
    return await ExoticQuirkEngine.runHandshake(this);
  }

  async onDeleted() {
    try { require('./metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    if (super.onDeleted) { await super.onDeleted(); }
  }
}

module.exports = UniversalZigbeeDevice;




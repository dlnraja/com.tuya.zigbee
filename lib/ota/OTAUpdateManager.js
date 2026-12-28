'use strict';

/**
 * OTAUpdateManager - OTA Update Orchestration
 *
 * Inspired by fairecasoimeme/zigbee-OTA
 * Manages OTA firmware updates for Zigbee devices
 *
 * Features:
 * - Automatic update checking
 * - Progress monitoring
 * - Retry mechanism
 * - User notifications
 * - Update scheduling
 * - Idea #42: Z2M OTA repository auto-discovery and notification
 */

const OTARepository = require('./OTARepository');
const { getWakeInstruction } = require('./HomeyDeviceUpdates');

class OTAUpdateManager {

  constructor(homey) {
    this.homey = homey;
    this.repository = new OTARepository(homey);
    this.activeUpdates = new Map();
    this.updateHistory = [];

    // v9.1.0: Firmware version tracking and endpoint change detection (Issue #2)
    this.firmwareVersions = new Map(); // deviceId -> { version, endpointSnapshot, lastChecked }
    this.endpointWatchers = new Map(); // deviceId -> intervalId

    // Idea #42: Z2M OTA discovery state
    this.discoveredUpdates = new Map(); // deviceId -> { currentVersion, availableVersion, url, lastChecked }
    this.autoCheckInterval = null;
    this.lastFullScan = null;
  }

  // ===============================================================================
  // v9.1.0: FIRMWARE VERSION TRACKING & ENDPOINT CHANGE DETECTION (Issue #2)
  // ===============================================================================

  /**
   * Track firmware version for a device
   * Called during device initialization to establish baseline
   */
  trackFirmwareVersion(device) {
    try {
      const deviceId = device.getData()?.id;
      if (!deviceId) {return;}

      const otaInfo = this.getDeviceOTAInfo(device);
      if (!otaInfo) {return;}

      const endpointSnapshot = this._captureEndpointSnapshot(device);

      this.firmwareVersions.set(deviceId, {
        version: otaInfo.fileVersion,
        manufacturerCode: otaInfo.manufacturerCode,
        imageType: otaInfo.imageType,
        endpointSnapshot,
        lastChecked: Date.now(),
        lastVersionChange: null
      });

      this.log(`[OTA-TRACK] Tracked firmware v${otaInfo.fileVersion} for ${device.getName()}`);
    } catch (err) {
      this.log(`[OTA-TRACK] Failed to track firmware: ${err.message}`);
    }
  }

  /**
   * v9.0.385: Validate an OTA image header before flashing.
   * Checks the Zigbee OTA magic (0x0BEEF11E), manufacturer code match,
   * imageType match (when the device advertises one) and that the image
   * version is really newer than the device's current version.
   * Throws on any mismatch - never flash an unverified image.
   */
  _validateImageHeader(imageBuffer, updateCheck, device) {
    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length < 56) {
      throw new Error('[OTA-SEC] Image too small to contain an OTA header');
    }
    const magic = imageBuffer.readUInt32LE(0);
    if (magic !== 0x0BEEF11E) {
      throw new Error(`[OTA-SEC] Invalid OTA magic: 0x${magic.toString(16)} (expected 0x0BEEF11E)`);
    }
    const headerMfr = imageBuffer.readUInt16LE(10);
    const headerType = imageBuffer.readUInt16LE(12);
    const headerVersion = imageBuffer.readUInt32LE(14);

    if (updateCheck.manufacturerCode && headerMfr !== updateCheck.manufacturerCode) {
      throw new Error(`[OTA-SEC] Manufacturer mismatch: image ${headerMfr} vs device ${updateCheck.manufacturerCode}`);
    }
    if (updateCheck.imageType && headerType !== updateCheck.imageType) {
      throw new Error(`[OTA-SEC] imageType mismatch: image ${headerType} vs device ${updateCheck.imageType}`);
    }
    if (headerVersion <= updateCheck.currentVersion) {
      throw new Error(`[OTA-SEC] Image version ${headerVersion} not newer than current ${updateCheck.currentVersion}`);
    }
    this.log(`[OTA-SEC] Header OK: mfr=${headerMfr} type=${headerType} v${headerVersion}`);
  }

  /**
   * Check if firmware has changed since last check
   * Returns change info if endpoints were modified by OTA
   */
  checkFirmwareChange(device) {
    try {
      const deviceId = device.getData()?.id;
      if (!deviceId) {return null;}

      const tracked = this.firmwareVersions.get(deviceId);
      if (!tracked) {return null;}

      const currentInfo = this.getDeviceOTAInfo(device);
      if (!currentInfo) {return null;}

      const changes = [];

      // Check version change
      if (currentInfo.fileVersion !== tracked.version) {
        changes.push({
          type: 'version',
          from: tracked.version,
          to: currentInfo.fileVersion
        });
        this.log(`[OTA-TRACK] Firmware version changed: ${tracked.version} -> ${currentInfo.fileVersion}`);
      }

      // Check endpoint changes
      const currentSnapshot = this._captureEndpointSnapshot(device);
      const endpointChanges = this._compareEndpointSnapshots(tracked.endpointSnapshot, currentSnapshot);

      if (endpointChanges.length > 0) {
        changes.push(...endpointChanges);
        this.log(`[OTA-TRACK] Endpoint changes detected:`, endpointChanges);
      }

      if (changes.length > 0) {
        // Update tracked info
        this.firmwareVersions.set(deviceId, {
          ...tracked,
          version: currentInfo.fileVersion,
          endpointSnapshot: currentSnapshot,
          lastChecked: Date.now(),
          lastVersionChange: Date.now()
        });

        return {
          deviceId,
          deviceName: device.getName(),
          changes,
          timestamp: Date.now()
        };
      }

      // Update lastChecked
      tracked.lastChecked = Date.now();
      return null;

    } catch (err) {
      this.log(`[OTA-TRACK] Firmware check error: ${err.message}`);
      return null;
    }
  }

  /**
   * Capture endpoint snapshot for comparison
   */
  _captureEndpointSnapshot(device) {
    try {
      const zclNode = device.zclNode;
      if (!zclNode?.endpoints) {return {};}

      const snapshot = {};
      for (const [epId, endpoint] of Object.entries(zclNode.endpoints)) {
        snapshot[epId] = {
          clusters: Object.keys(endpoint.clusters || {}),
          manufacturerId: endpoint.manufacturerId || null,
          profileId: endpoint.profileId || null,
          deviceId: endpoint.deviceId || null
        };
      }
      return snapshot;
    } catch (err) {
      return {};
    }
  }

  /**
   * Compare endpoint snapshots and detect changes
   */
  _compareEndpointSnapshots(oldSnapshot, newSnapshot) {
    const changes = [];

    // Check for removed endpoints
    for (const epId of Object.keys(oldSnapshot)) {
      if (!newSnapshot[epId]) {
        changes.push({
          type: 'endpoint_removed',
          endpoint: epId,
          detail: `Endpoint ${epId} removed after firmware update`
        });
      }
    }

    // Check for added or modified endpoints
    for (const [epId, newEp] of Object.entries(newSnapshot)) {
      const oldEp = oldSnapshot[epId];

      if (!oldEp) {
        changes.push({
          type: 'endpoint_added',
          endpoint: epId,
          detail: `Endpoint ${epId} added after firmware update`
        });
      } else {
        // Check cluster changes
        const oldClusters = new Set(oldEp.clusters);
        const newClusters = new Set(newEp.clusters);

        const addedClusters = [...newClusters].filter(c => !oldClusters.has(c));
        const removedClusters = [...oldClusters].filter(c => !newClusters.has(c));

        if (addedClusters.length > 0) {
          changes.push({
            type: 'clusters_added',
            endpoint: epId,
            clusters: addedClusters,
            detail: `Clusters added on EP${epId}: ${addedClusters.join(', ')}`
          });
        }

        if (removedClusters.length > 0) {
          changes.push({
            type: 'clusters_removed',
            endpoint: epId,
            clusters: removedClusters,
            detail: `Clusters removed from EP${epId}: ${removedClusters.join(', ')}`
          });
        }
      }
    }

    return changes;
  }

  /**
   * Notify user about endpoint changes after firmware update
   */
  async notifyEndpointChanges(changeInfo) {
    if (!changeInfo || !changeInfo.changes.length) {return;}

    const summary = changeInfo.changes
      .map(c => c.detail)
      .join('; ');

    try {
      await this.homey.notifications.createNotification({
        excerpt: `[${changeInfo.deviceName}] Firmware update changed device endpoints: ${summary}. Re-pairing may be needed if device stops working.`
      });
    } catch (e) { /* notification failed */ }

    this.log(`[OTA-TRACK] Endpoint changes for ${changeInfo.deviceName}: ${summary}`);
  }

  /**
   * Start watching a device for endpoint changes
   */
  startEndpointWatcher(device, intervalMs = 300000) { // 5 min default
    const deviceId = device.getData()?.id;
    if (!deviceId) {return;}

    // Stop existing watcher if any
    this.stopEndpointWatcher(deviceId);

    // Track initial firmware version
    this.trackFirmwareVersion(device);

    // Start periodic checks
    const intervalId = this.homey.setInterval(() => {
      if (this._destroyed) {return;}
      const changeInfo = this.checkFirmwareChange(device);
      if (changeInfo) {
        this.notifyEndpointChanges(changeInfo);
      }
    }, intervalMs);

    this.endpointWatchers.set(deviceId, intervalId);
    this.log(`[OTA-TRACK] Started endpoint watcher for ${device.getName()}`);
  }

  /**
   * Stop watching a device
   */
  stopEndpointWatcher(deviceId) {
    const intervalId = this.endpointWatchers.get(deviceId);
    if (intervalId) {
      clearInterval(intervalId);
      this.endpointWatchers.delete(deviceId);
    }
  }

  // ===============================================================================
  // Idea #42: Z2M OTA FIRMWARE UPDATE DISCOVERY
  // ===============================================================================

  /**
   * Start automatic periodic OTA update discovery checks.
   * Scans all connected Zigbee devices and queries the Z2M OTA repository
   * for available firmware updates. Notifies users when updates are found.
   *
   * @param {number} intervalMs - Check interval (default: 6 hours)
   */
  startAutoDiscovery(intervalMs = 6 * 60 * 60 * 1000) {
    if (this.autoCheckInterval) {
      this.homey.clearInterval(this.autoCheckInterval);
    }

    this.log('[OTA-DISCOVER] Starting auto-discovery, interval:', Math.round(intervalMs / 60000), 'min');

    // Run first check after 2 minutes (let devices initialize)
    this.homey.setTimeout(() => { if (this._destroyed) {return;} this.runFullDiscoveryScan().catch(e =>
        this.log('[OTA-DISCOVER] Initial scan error:', e.message)
      ); }, 120000);

    this.autoCheckInterval = this.homey.setInterval(() => {
      if (this._destroyed) {return;}
      this.runFullDiscoveryScan().catch(e =>
        this.log('[OTA-DISCOVER] Periodic scan error:', e.message)
      );
    }, intervalMs);
  }

  /**
   * Stop automatic OTA discovery.
   */
  stopAutoDiscovery() {
    if (this.autoCheckInterval) {
      this.homey.clearInterval(this.autoCheckInterval);
      this.autoCheckInterval = null;
    }
    this.log('[OTA-DISCOVER] Auto-discovery stopped');
  }

  /**
   * Run a full discovery scan across all connected Zigbee devices.
   * Queries the Z2M OTA repository (Koenkk + fairecasoimeme indexes)
   * for each device's manufacturer code and image type.
   */
  async runFullDiscoveryScan() {
    this.log('[OTA-DISCOVER] Starting full discovery scan...');
    const startTime = Date.now();
    let checkedCount = 0;
    let updatesFound = 0;

    try {
      const drivers = Object.values(this.homey.drivers?.getDrivers?.() || {});
      for (const driver of drivers) {
        const devices = driver.getDevices?.() || [];
        for (const device of devices) {
          // Only scan Zigbee devices with OTA capability
          if (!device.zclNode) {continue;}
          if (device.getData?.()?.protocol !== 'zigbee') {continue;}

          try {
            const result = await this.checkUpdate(device);
            checkedCount++;

            if (result && result.available) {
              updatesFound++;
              const deviceKey = device.getData().id;
              const previous = this.discoveredUpdates.get(deviceKey);
              this.discoveredUpdates.set(deviceKey, {
                deviceName: device.getName(),
                currentVersion: result.currentVersion,
                availableVersion: result.newVersion,
                url: result.url,
                changelog: result.changelog,
                lastChecked: Date.now(),
                size: result.size,
              });

              this.log(`[OTA-DISCOVER] Update available for ${device.getName()}: v${result.currentVersion} -> v${result.newVersion}`);

              // v9.0.378: notify + flow trigger only for NEW versions (dedup)
              if (!previous || previous.availableVersion !== result.newVersion) {
                try {
                  // v9.0.379: notification avec guidance (Tuya MCU = flash via
                  // app constructeur ou passerelle, ZCL = flash local possible)
                  const isTuyaMcu = result.isTuyaMcu === true;
                  const guidance = isTuyaMcu
                    ? 'Flash via the manufacturer app or a Zigbee2MQTT setup with the Tuya OTA URL.'
                    : 'Flash from the device page (OTA check) or via Zigbee2MQTT.';
                  await this.homey.notifications.createNotification({
                    excerpt: `OTA update for ${device.getName()}: v${result.currentVersion} -> v${result.newVersion}. ${guidance}`,
                  });
                } catch (e) { this.log('[OTA-DISCOVER] notification failed:', e.message); }
                try {
                  const card = this.homey.flow.getDeviceTriggerCard('ota_update_available');
                  await card.trigger(device, {
                    current_version: String(result.currentVersion),
                    new_version: String(result.newVersion),
                  });
                } catch (e) { this.log('[OTA-DISCOVER] trigger failed:', e.message); }
              }
            }
          } catch (e) {
            // Silently skip devices that fail OTA info extraction
          }
        }
      }
    } catch (e) {
      this.log('[OTA-DISCOVER] Scan error:', e.message);
    }

    this.lastFullScan = Date.now();
    const elapsed = Date.now() - startTime;

    this.log(`[OTA-DISCOVER] Scan complete: ${checkedCount} devices checked, ${updatesFound} updates found in ${elapsed}ms`);

    // Notify users if updates were found
    if (updatesFound > 0) {
      await this._notifyDiscoveredUpdates();
    }

    // Update app insight counter
    try {
      await this.homey.insights?.createLog?.('ota_updates', {
        type: 'number',
      });
    } catch (e) { /* insight might not exist */ }

    return { checkedCount, updatesFound, elapsed };
  }

  /**
   * Notify the user about all discovered firmware updates.
   */
  async _notifyDiscoveredUpdates() {
    if (this.discoveredUpdates.size === 0) {return;}

    const summary = [];
    for (const [deviceId, info] of this.discoveredUpdates) {
      const age = info.lastChecked ? Math.round((Date.now() - info.lastChecked) / 3600000) : 0;
      summary.push(`${info.deviceName}: v${info.currentVersion} -> v${info.availableVersion}`);
    }

    const message = summary.length === 1
      ? `Firmware update available: ${summary[0]}`
      : `${summary.length} firmware updates available: ${summary.slice(0, 3).join('; ')}${summary.length > 3 ? ` (+${summary.length - 3} more)` : ''}`;

    try {
      await this.homey.notifications.createNotification({
        excerpt: `[OTA Discovery] ${message}`
      });
    } catch (e) { /* notification failed */ }

    this.log(`[OTA-DISCOVER] Notification sent: ${message}`);
  }

  /**
   * Get all discovered but not yet installed updates.
   * Returns an array of update objects with device info.
   */
  getDiscoveredUpdates() {
    return Array.from(this.discoveredUpdates.entries()).map(([deviceId, info]) => ({
      deviceId,
      ...info,
    }));
  }

  /**
   * Get discovery scan statistics.
   */
  getDiscoveryStats() {
    return {
      discoveredCount: this.discoveredUpdates.size,
      lastScan: this.lastFullScan,
      autoCheckActive: !!this.autoCheckInterval,
      discovered: Array.from(this.discoveredUpdates.entries()).map(([id, info]) => ({
        deviceId: id,
        deviceName: info.deviceName,
        currentVersion: info.currentVersion,
        availableVersion: info.availableVersion,
        lastChecked: info.lastChecked,
      })),
    };
  }

  /**
   * Clear discovery cache for a specific device (e.g., after update is applied).
   */
  clearDiscoveryForDevice(deviceId) {
    this.discoveredUpdates.delete(deviceId);
  }

  /**
   * Clear all discovery cache.
   */
  clearDiscoveryCache() {
    this.discoveredUpdates.clear();
    this.log('[OTA-DISCOVER] Discovery cache cleared');
  }

  /**
   * Cleanup all watchers and discovery state
   */
  cleanup() {
    this.stopAutoDiscovery();
    for (const [deviceId, intervalId] of this.endpointWatchers) {
      clearInterval(intervalId);
    }
    this.endpointWatchers.clear();
    this.firmwareVersions.clear();
    this.discoveredUpdates.clear();
  }
  
  /**
   * Check if update is available for device
   */
  async checkUpdate(device) {
    try {
      const otaInfo = this.getDeviceOTAInfo(device);
      
      if (!otaInfo) {
        return { available: false, reason: 'No OTA info' };
      }
      
      const { manufacturerCode, imageType, fileVersion } = otaInfo;

      // v10.6.0: version UNKNOWN (0 = swBuildId unparsable) - any indexed image
      // would look "newer" and spam false "update available" notifications.
      // With ~31 stale public Tuya images in existence, unknown means "we
      // cannot tell", not "upgrade!".
      if (!fileVersion) {
        return { available: false, reason: 'Current firmware version unknown - cannot determine update status' };
      }

      // Query repository (v9.0.378: device context for per-model matching)
      const availableImage = await this.repository.findImage(
        manufacturerCode,
        imageType,
        fileVersion,
        { modelId: otaInfo.modelId || null, manufacturerName: otaInfo.manufacturerName || null }
      );
      
      if (!availableImage) {
        return { available: false, reason: 'No update found' };
      }
      
      if (availableImage.fileVersion > fileVersion) {
        return {
          available: true,
          currentVersion: fileVersion,
          newVersion: availableImage.fileVersion,
          size: availableImage.size,
          url: availableImage.url,
          sha512: availableImage.sha512 || null, // v9.0.385: propagé pour vérif au flash
          changelog: availableImage.changelog || 'No changelog available',
          isTuyaMcu: imageType === 0, // fallback MCU Tuya (pas de cluster OTA ZCL)
        };
      }
      
      return { available: false, reason: 'Already up to date' };
      
    } catch (err) {
      this.error('[OTA] Check update failed:', err);
      return { available: false, reason: err.message };
    }
  }
  
  /**
   * Perform OTA update.
   *
   * P2932: the app never drives the OTA transfer. In the Zigbee OTA cluster
   * 0x0019 (ZCL spec ch. 11) queryNextImageRequest, imageBlockRequest /
   * imagePageRequest and upgradeEndRequest are sent BY THE DEVICE to the OTA
   * server; on Homey >= 13.2 that server is Homey itself (Device Updates). It
   * selects the image from driver.firmwareUpdates, serves blocks and pages,
   * detects stalled transfers and lets the user retry; sleepy devices get the
   * driver's wakeInstruction. Older code downloaded the image here and sent
   * queryNextImageRequest TO the device (wrong direction) after a misleading
   * "update started" notification. Updates are therefore never forced: the
   * user starts them in Homey. This method only reports where to do it.
   * (Replaces the v10.6.0 guard 'OTA flashing is not supported on Homey',
   * true before Homey 13.2 only.)
   *
   * @returns {Promise<{success:false, code:string, message:string, nativeVersion?:number}>}
   */
  async performUpdate(device, options = {}) {
    const deviceId = device.getData().id;
    if (this.activeUpdates.has(deviceId)) {
      throw new Error('Update already in progress');
    }
    const updateCheck = await this.checkUpdate(device);
    const native = this.findBundledNativeUpdate(device, updateCheck.available ? { ...this.getDeviceOTAInfo(device), currentVersion: updateCheck.currentVersion } : null);
    if (native) {
      const wake = getWakeInstruction(device);
      const wakeSuffix = wake ? ` Wake tip: ${wake}` : '';
      return {
        success: false, code: 'OTA_USE_HOMEY_DEVICE_UPDATES', nativeVersion: native.fileVersion,
        message: `Firmware v${native.fileVersion} is shipped with this app. Start it in Homey: device > Maintenance > Check Device Updates (Homey >= 13.2, mobile app >= 9.10).${wakeSuffix}`,
      };
    }
    if (!updateCheck.available) {
      throw new Error(updateCheck.reason || 'No update available');
    }
    return {
      success: false, code: 'OTA_NOT_BUNDLED',
      message: `v${updateCheck.newVersion} exists in a public index but is not shipped with this app, so Homey cannot install it. Use the manufacturer app or Zigbee2MQTT.`,
    };
  }

  /**
   * P2932: on-demand fetch of an indexed image with verification only (SHA512
   * from the index, then OTA header: magic, manufacturer code, image type,
   * strictly newer version). Bounded by OTARepository (HTTPS, 2 MB, 60 s).
   * Used for diagnostics and by the build-time image tool; it never flashes.
   * @returns {Promise<{bytes:number, fileVersion:number}>}
   */
  async fetchAndVerifyImage(updateCheck, device = null) {
    if (!updateCheck?.url) {throw new Error('No image URL');}
    const imageBuffer = await this.repository.downloadImage(updateCheck.url, updateCheck.sha512 || null);
    this._validateImageHeader(imageBuffer, updateCheck, device);
    return { bytes: imageBuffer.length, fileVersion: imageBuffer.readUInt32LE(14) };
  }

  /**
   * Monitor update progress
   */
  monitorProgress(device, updateState) {
    const deviceId = device.getData().id;
    
    // Listen for progress events
    const progressListener = (progress) => {
      updateState.progress = progress;
      updateState.status = 'updating';
      
      this.log(`[OTA] Progress for ${device.getName()}: ${progress}%`);
      
      // Emit progress event
      this.homey.emit('ota.progress', {
        deviceId: deviceId,
        progress: progress
      });
    };
    
    // Listen for completion
    const completeListener = async () => {
      updateState.progress = 100;
      updateState.status = 'complete';
      updateState.endTime = Date.now();

      this.log(`[OTA] Update complete for ${device.getName()}`);

      // v9.1.0: Check for endpoint changes after firmware update
      this.homey.setTimeout(async () => { if (this._destroyed) {return;} try {
          const changeInfo = this.checkFirmwareChange(device);
          if (changeInfo) {
            await this.notifyEndpointChanges(changeInfo);
          }
          // Restart endpoint watcher with new baseline
          this.startEndpointWatcher(device);
        } catch (e) {
          this.log(`[OTA-TRACK] Post-update check failed: ${e.message}`);
        } }, 10000); // Wait 10s for device to restart

      // Add to history
      this.updateHistory.push(updateState);

      // Remove from active
      this.activeUpdates.delete(deviceId);

      // Notify user
      await this.homey.notifications.createNotification({
        excerpt: `Firmware update completed for ${device.getName()}`
      });

      // Clean up listeners
      device.removeListener('ota.progress', progressListener);
      device.removeListener('ota.complete', completeListener);
      device.removeListener('ota.error', errorListener);
    };
    
    // Listen for errors
    const errorListener = async (error) => {
      updateState.status = 'error';
      updateState.error = error;
      updateState.endTime = Date.now();
      
      this.error(`[OTA] Update error for ${device.getName()}:`, error);
      
      // Add to history
      this.updateHistory.push(updateState);
      
      // Remove from active
      this.activeUpdates.delete(deviceId);
      
      // Notify user
      await this.homey.notifications.createNotification({
        excerpt: `Firmware update error for ${device.getName()}: ${error.message}`
      });
      
      // Clean up listeners
      device.removeListener('ota.progress', progressListener);
      device.removeListener('ota.complete', completeListener);
      device.removeListener('ota.error', errorListener);
    };
    
    // Register listeners
    device.on('ota.progress', progressListener);
    device.on('ota.complete', completeListener);
    device.on('ota.error', errorListener);
  }
  
  /**
   * P2932: firmware image shipped in this driver's manifest (driver.firmwareUpdates)
   * that Homey Device Updates would select for this device, using the SDK
   * selection rules: device manufacturerName/productId, same manufacturerCode
   * and imageType, optional min/max file version, strictly newer fileVersion.
   * Returns { fileVersion, name } or null. Read-only.
   */
  findBundledNativeUpdate(device, info = null) {
    try {
      const fw = device?.driver?.manifest?.firmwareUpdates
        || (typeof device?.getDriver === 'function' ? device.getDriver()?.manifest?.firmwareUpdates : null);
      if (!fw || !Array.isArray(fw.updates)) {return null;}
      const ota = info || this.getDeviceOTAInfo(device) || {};
      const mfr = String(device.getSetting?.('zb_manufacturer_name') || ota.manufacturerName || '');
      const pid = String(device.getSetting?.('zb_model_id') || ota.modelId || '');
      const current = Number(ota.currentVersion ?? ota.fileVersion) || 0;
      let best = null;
      for (const u of fw.updates) {
        const mfrs = [].concat(u?.device?.manufacturerName || []);
        const pids = [].concat(u?.device?.productId || []);
        if (mfrs.length && !mfrs.includes(mfr)) {continue;}
        if (pids.length && !pids.includes(pid)) {continue;}
        for (const f of u.files || []) {
          if (ota.manufacturerCode && f.manufacturerCode !== ota.manufacturerCode) {continue;}
          if (ota.imageType && f.imageType !== ota.imageType) {continue;}
          if (f.minFileVersion != null && current < f.minFileVersion) {continue;}
          if (f.maxFileVersion != null && current > f.maxFileVersion) {continue;}
          if (ota.hardwareVersion != null) {
            const hw = Number(ota.hardwareVersion);
            if (Number.isFinite(hw)) {
              if (f.minHardwareVersion != null && hw < f.minHardwareVersion) {continue;}
              if (f.maxHardwareVersion != null && hw > f.maxHardwareVersion) {continue;}
            }
          }
          if (!(f.fileVersion > current)) {continue;}
          if (!best || f.fileVersion > best.fileVersion) {best = { fileVersion: f.fileVersion, name: f.name };}
        }
      }
      return best;
    } catch (e) {
      return null;
    }
  }

  /**
   * Get device OTA info
   */
  getDeviceOTAInfo(device) {
    try {
      const zclNode = device.zclNode;
      if (!zclNode) {return null;}

      const endpoints = zclNode.endpoints || {};
      const endpoint = endpoints[1];
      const modelId = device.getSetting?.('zb_model_id') || null;
      const manufacturerName = device.getSetting?.('zb_manufacturer_name') || null;
      let otaCluster = endpoint?.clusters?.otaUpdate || endpoint?.clusters?.ota || null;
      if (!otaCluster) {
        for (const epKey of Object.keys(endpoints)) {
          const candidate = endpoints[epKey]?.clusters?.otaUpdate || endpoints[epKey]?.clusters?.ota;
          if (candidate) { otaCluster = candidate; break; }
        }
      }
      if (otaCluster) {
        return {
          manufacturerCode: zclNode.manufacturerId || 0,
          imageType: otaCluster.imageType || 0,
          fileVersion: otaCluster.currentFileVersion || 0,
          ...otaCluster.hardwareVersion != null ? { hardwareVersion: otaCluster.hardwareVersion } : {},
          modelId,
          manufacturerName,
        };
      }

      // v9.0.378: Tuya MCU fallback - most Tuya devices have no ZCL OTA
      // cluster (firmware comes via Tuya MCU). Tuya manufacturer code is
      // 0x1141 (4417); imageType stays unknown (0) and the provider matches
      // by manufacturerName from the index restrictions.
      if (manufacturerName && String(manufacturerName).startsWith('_T')) {
        // Try to read the REAL current firmware version from the basic cluster
        // (swBuildId / appVersion) to avoid false "update available" positives
        let fileVersion = 0;
        try {
          const basic = endpoint?.clusters?.basic;
          const attrs = basic?.attributes || {};
          const sw = attrs.swBuildId ?? attrs.appVersion ?? attrs.stackVersion;
          const parsed = parseInt(sw, 10);
          if (Number.isFinite(parsed) && parsed > 0) {fileVersion = parsed;}
        } catch { /* keep 0 */ }
        return {
          manufacturerCode: 4417,
          imageType: 0,
          fileVersion, // dedup via discoveredUpdates quand 0 (inconnu)
          modelId,
          manufacturerName,
        };
      }
      return null;
    } catch (err) {
      return null;
    }
  }
  
  /**
   * Get active updates
   */
  getActiveUpdates() {
    return Array.from(this.activeUpdates.values());
  }
  
  /**
   * Get update history
   */
  getUpdateHistory(limit = 10) {
    return this.updateHistory.slice(-limit);
  }
  
  /**
   * Cancel update
   */
  async cancelUpdate(deviceId) {
    const updateState = this.activeUpdates.get(deviceId);
    
    if (!updateState) {
      throw new Error('No active update for device');
    }
    
    updateState.status = 'cancelled';
    updateState.endTime = Date.now();
    
    this.activeUpdates.delete(deviceId);
    this.updateHistory.push(updateState);
    
    this.log(`[OTA] Update cancelled for device ${deviceId}`);
  }
  
  // Logging helpers
  /**
   * P2935: passive record of OTA client commands the device itself sends
   * (queryNextImageRequest / imageBlockRequest / upgradeEndRequest, ZCL 0x0019),
   * captured by lib/zigbee/cluster/ClusterLayerAttach. Gives the REAL running
   * fileVersion / imageType / manufacturerCode, and progress if Homey core
   * (Device Updates) is flashing. Never answers the device. Bounded map.
   */
  noteClientRequest(device, command, args = {}, meta = {}) {
    try {
      if (!this.clientReports) { this.clientReports = new Map(); }
      const id = device?.getData?.()?.id;
      if (!id) { return null; }
      const prev = this.clientReports.get(id) || {};
      const now = Date.now();
      const rec = Object.assign({}, prev, { lastCommand: command, lastAt: now, endpoint: meta.endpoint });
      if (typeof args.fileVersion === 'number') { rec.fileVersion = args.fileVersion; }
      if (typeof args.imageType === 'number') { rec.imageType = args.imageType; }
      if (typeof args.manufacturerCode === 'number') { rec.manufacturerCode = args.manufacturerCode; }
      if (command === 'imageBlockRequest' && typeof args.fileOffset === 'number') {
        rec.lastOffset = args.fileOffset;
        const st = this.activeUpdates.get(id);
        if (st && st.imageSize) { st.progress = Math.min(99, Math.round(100 * args.fileOffset / st.imageSize)); st.status = 'transferring'; }
      }
      if (command === 'upgradeEndRequest') {
        rec.lastEndStatus = args.status;
        if (this.updateHistory.length >= 50) { this.updateHistory.shift(); }
        this.updateHistory.push({ deviceId: id, event: 'upgradeEndRequest', status: args.status, fileVersion: args.fileVersion, at: now });
      }
      this.clientReports.delete(id);
      this.clientReports.set(id, rec);
      while (this.clientReports.size > 200) { this.clientReports.delete(this.clientReports.keys().next().value); }
      return rec;
    } catch (_e) { return null; }
  }

  getClientReport(deviceId) {
    return (this.clientReports && this.clientReports.get(deviceId)) || null;
  }

  log(...args) {
    if (this.homey?.log) {
      this.homey.log('[OTAUpdateManager]', ...args);
    }
  }

  error(...args) {
    if (this.homey?.error) {
      this.homey.error('[OTAUpdateManager]', ...args);
    }
  }
}

module.exports = OTAUpdateManager;

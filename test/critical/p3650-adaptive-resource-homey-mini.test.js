'use strict';
// P3650: Adaptive CPU/memory/event-loop resource manager, Homey Pro mini (1 GB) profile,
// UniversalThrottleManager analog windows & pressure scaling, data-collector throttling
// & listener cleanup, and interval leak cleanup.
const { describe, it, afterEach } = require('../_support/dual-runner');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const ARM = require(path.join(ROOT, 'lib/utils/AdaptiveResourceManager'));
const { AdaptiveResourceManager } = ARM;
const MemoryBudgetMod = require(path.join(ROOT, 'lib/memory/MemoryBudget'));
const { BootTxGate } = require(path.join(ROOT, 'lib/performance/BootTxGate'));
const BootBudget = require(path.join(ROOT, 'lib/performance/BootBudget'));
const UTM = require(path.join(ROOT, 'lib/utils/UniversalThrottleManager'));
const DataCollector = require(path.join(ROOT, 'lib/utils/data-collector'));
const TuyaModernExtend = require(path.join(ROOT, 'lib/tuya/TuyaModernExtend'));

const ONE_GB = 1024 * 1024 * 1024;
const TWO_GB = 2 * ONE_GB;
const MB = 1024 * 1024;

describe('P3650 AdaptiveResourceManager & Homey Pro mini profile', () => {
  const savedMiniEnv = process.env.HOMEY_MINI;

  afterEach(() => {
    if (savedMiniEnv === undefined) {
      delete process.env.HOMEY_MINI;
    } else {
      process.env.HOMEY_MINI = savedMiniEnv;
    }
    ARM._resetShared();
    MemoryBudgetMod._resetShared();
    UTM.startCleanup();
  });

  it('detects Homey Pro mini (1 GB RAM) vs standard Homey Pro (2 GB RAM)', () => {
    const mini = new AdaptiveResourceManager({
      totalMemBytes: ONE_GB,
      cpuCount: 4,
      env: {},
      memoryUsageFn: () => ({ heapUsed: 18 * MB, rss: 30 * MB }),
    });
    assert.strictEqual(mini.isConstrainedHardware(), true);
    assert.strictEqual(mini.isHomeyMini, true);
    assert.strictEqual(mini.getPressureLevel(), 'normal');
    assert.strictEqual(mini.getThrottleMultiplier(), 1.5);
    assert.strictEqual(mini.getMaxBootConcurrency(), 1);
    assert.strictEqual(mini.getCacheCap(1000), 600);
    assert.strictEqual(mini.getPollInterval(10000), 15000);

    const pro = new AdaptiveResourceManager({
      totalMemBytes: TWO_GB,
      cpuCount: 4,
      env: {},
      memoryUsageFn: () => ({ heapUsed: 18 * MB, rss: 30 * MB }),
    });
    assert.strictEqual(pro.isConstrainedHardware(), false);
    assert.strictEqual(pro.isHomeyMini, false);
    assert.strictEqual(pro.getPressureLevel(), 'normal');
    assert.strictEqual(pro.getThrottleMultiplier(), 1);
    assert.strictEqual(pro.getMaxBootConcurrency(), 2);
    assert.strictEqual(pro.getCacheCap(1000), 1000);
    assert.strictEqual(pro.getPollInterval(10000), 10000);
  });

  it('cpuwarn triggers critical pressure (4x throttle) and invokes registered cache pruners', () => {
    let now = 1000000;
    const arm = new AdaptiveResourceManager({
      totalMemBytes: TWO_GB,
      cpuCount: 4,
      env: {},
      nowFn: () => now,
      memoryUsageFn: () => ({ heapUsed: 20 * MB, rss: 40 * MB }),
    });
    const pruned = [];
    arm.registerCachePruner('test-cache', (reason) => pruned.push(reason));

    const fakeHomey = new EventEmitter();
    let intervalsCreated = 0;
    let intervalsCleared = 0;
    fakeHomey.setInterval = () => { intervalsCreated++; return { id: intervalsCreated }; };
    fakeHomey.clearInterval = () => { intervalsCleared++; };

    arm.attach(fakeHomey);
    assert.strictEqual(intervalsCreated, 1);
    assert.strictEqual(fakeHomey.listenerCount('cpuwarn'), 1);

    fakeHomey.emit('cpuwarn');
    assert.strictEqual(arm.getPressureLevel(), 'critical');
    assert.strictEqual(arm.getThrottleMultiplier(), 4);
    assert.strictEqual(arm.getMaxBootConcurrency(), 1);
    assert.strictEqual(arm.getCacheCap(1000), 250);
    assert.deepStrictEqual(pruned, ['cpuwarn']);

    // Cooldown expires after 5 minutes
    now += (5 * 60 * 1000) + 1;
    assert.strictEqual(arm.getPressureLevel(), 'normal');

    // destroy() clears interval and detaches cpuwarn listener cleanly
    arm.destroy();
    assert.strictEqual(intervalsCleared, 1);
    assert.strictEqual(fakeHomey.listenerCount('cpuwarn'), 0);
  });

  it('escalates pressure on RSS thresholds and event-loop lag, and prunes caches', () => {
    const now = 2000000;
    let rssMB = 30;
    const arm = new AdaptiveResourceManager({
      totalMemBytes: ONE_GB,
      cpuCount: 4,
      env: {},
      nowFn: () => now,
      memoryUsageFn: () => ({ heapUsed: 18 * MB, rss: rssMB * MB }),
    });
    const pruned = [];
    arm.registerCachePruner('rss-pruner', (reason) => pruned.push(reason));

    assert.strictEqual(arm.sample(), 'normal');
    rssMB = 52;
    assert.strictEqual(arm.sample(), 'elevated');
    assert.strictEqual(arm.getThrottleMultiplier(), 2);

    rssMB = 64;
    assert.strictEqual(arm.sample(), 'high');
    assert.strictEqual(arm.getThrottleMultiplier(), 3);
    assert.strictEqual(pruned.length, 1);

    rssMB = 78;
    assert.strictEqual(arm.sample(), 'critical');
    assert.strictEqual(arm.getThrottleMultiplier(), 4);
    assert.strictEqual(pruned.length, 2);

    // Drop RSS back to normal and verify event-loop lag escalation
    rssMB = 25;
    assert.strictEqual(arm.sample(), 'normal');
    assert.strictEqual(arm.recordEventLoopLag(200, now), 'elevated');
    assert.strictEqual(arm.recordEventLoopLag(450, now), 'critical');
  });

  it('wires Homey Pro mini profile into MemoryBudget, BootTxGate, and BootBudget', () => {
    process.env.HOMEY_MINI = '1';
    ARM._resetShared();

    const mb = new MemoryBudgetMod.MemoryBudget({
      read: () => ({ heapUsed: 35, rss: 65, src: 'test' }),
    });
    assert.strictEqual(mb.thresholds.elevated, 30);
    assert.strictEqual(mb.thresholds.high, 42);
    assert.strictEqual(mb.thresholds.critical, 55);
    // rss=65 MB hits mini RSS high threshold (62 MB) even though heap=35 MB is elevated
    assert.strictEqual(mb.sample(), 'high');

    const gate = new BootTxGate({ uptimeMs: () => 0 });
    assert.strictEqual(gate.concurrency, 1);
    assert.strictEqual(gate.windowMs, 240000);

    assert.strictEqual(BootBudget.adaptiveCacheMemory(10 * MB), 4 * MB);
    assert.strictEqual(BootBudget.adaptiveCacheSize(10 * MB), 400);
    assert.strictEqual(BootBudget.shouldStartHeavyFeatures(30 * MB), false);
  });

  it('UniversalThrottleManager has all 11 new analog windows, scales under pressure, and stopCleanup clears interval', () => {
    const expectedWindows = {
      measure_noise: 4000,
      measure_co2: 5000,
      measure_pm25: 5000,
      measure_pm10: 5000,
      measure_voc: 5000,
      measure_pressure: 5000,
      measure_distance: 3000,
      meter_power: 5000,
      measure_ultraviolet: 5000,
      measure_water: 3000,
      measure_wind_strength: 3000,
      measure_rain: 5000,
    };
    for (const [cap, ms] of Object.entries(expectedWindows)) {
      assert.strictEqual(UTM.THROTTLE_WINDOWS[cap], ms, `missing or wrong window for ${cap}`);
    }

    process.env.HOMEY_MINI = '0';
    ARM._resetShared();
    assert.strictEqual(UTM.getThrottleWindow('measure_co2'), 5000);

    process.env.HOMEY_MINI = '1';
    ARM._resetShared();
    assert.strictEqual(UTM.getThrottleWindow('measure_co2'), 7500);

    ARM.onCpuWarn();
    assert.strictEqual(UTM.getThrottleWindow('measure_co2'), 20000);

    assert.strictEqual(typeof UTM.stopCleanup, 'function');
    UTM.stopCleanup();
    UTM.stopCleanup(); // idempotent
  });

  it('data-collector throttles rapid dpReport store writes (200 frames) and detaches listener on stop', async () => {
    const manager = new EventEmitter();
    const storeCalls = [];
    const logs = [];
    const device = {
      tuyaEF00Manager: manager,
      getData: () => ({ id: 'dc-p3650-dev-1' }),
      getName: () => 'Sound Sensor',
      setStoreValue: async (k, v) => { storeCalls.push({ k, v }); },
      log: (...a) => logs.push(a.join(' ')),
      error: () => {},
    };

    await DataCollector.registerTuyaDPListeners(device);
    assert.strictEqual(manager.listenerCount('dpReport'), 1);

    // Re-registering must not stack listeners
    await DataCollector.registerTuyaDPListeners(device);
    assert.strictEqual(manager.listenerCount('dpReport'), 1);

    storeCalls.length = 0;
    logs.length = 0;

    // Emit 200 rapid varying DP1 frames
    for (let i = 0; i < 200; i++) {
      manager.emit('dpReport', { dpId: 1, value: 40 + (i % 35), dpType: 2 });
    }
    await new Promise((r) => setImmediate(r));

    // Each store key should write at most once during the burst (<= 4 total keys)
    assert.ok(storeCalls.length <= 5, `expected bounded store writes, got ${storeCalls.length}`);
    assert.ok(logs.length <= 5, `expected sampled logs, got ${logs.length}`);

    // stopDeviceCollection detaches the dpReport listener
    DataCollector.stopDeviceCollection(device);
    assert.strictEqual(manager.listenerCount('dpReport'), 0);
  });

  it('TuyaModernExtend.stopTuyaTimeSync clears _tuyaTimeSyncInterval cleanly', async () => {
    let cleared = 0;
    const device = {
      _destroyed: false,
      homey: {
        setInterval: () => ({ fake: true }),
        clearInterval: () => { cleared++; },
      },
      log: () => {},
      error: () => {},
    };
    await TuyaModernExtend.tuyaTimeSync(device, { interval: 3600 });
    assert.ok(device._tuyaTimeSyncInterval);
    // Calling again clears previous interval first
    await TuyaModernExtend.tuyaTimeSync(device, { interval: 3600 });
    assert.strictEqual(cleared, 1);
    TuyaModernExtend.stopTuyaTimeSync(device);
    assert.strictEqual(cleared, 2);
    assert.strictEqual(device._tuyaTimeSyncInterval, null);
  });

  it('app.json manifest is Homey Pro mini compatible (sdk 3, local platform, no blocking required features)', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
    assert.strictEqual(manifest.sdk, 3);
    assert.ok(Array.isArray(manifest.platforms) && manifest.platforms.includes('local'));
    assert.strictEqual(manifest.platformLocalRequiredFeatures, undefined);
  });
});

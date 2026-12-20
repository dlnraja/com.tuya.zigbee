'use strict';

// P3651: Replay tests for unfixed bugs harvested from recent Homey diagnostic logs:
// 1. Diag 2026-12-20 (v9.0.1724, led_controller_dimmable TS0501B): PhysicalButtonMixin.onZigBeeMessage
//    swallowed ZCL global frames (0x0A ReportAttributes, 0x0B DefaultResponse) on levelControl/onOff,
//    stalling moveToLevelWithOnOff ~4.5s (triggering 10000ms timeout popup) and firing ghost physical flows.
// 2. Diag 2026-12-18 (v9.0.1718, presence_sensor_radar): GlobalTimeSyncEngine passed objectPayload
//    directly to tuya.mcuSyncTime, throwing "utc is an unexpected property" on payloadSize/payload cluster.
// 3. Diag 2026-12-12 (v9.0.1693, plug_energy_monitor _TZ3210_w0qqde0g): HomeyCompensationLayer passed
//    numeric IDs [0x0301, 0x0302] / [0x0602, 0x0603] to DeviceIOFacade.readZcl -> SDK readAttributes(),
//    throwing "769 is not a valid attribute of metering" / "1538 is not a valid attribute".

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = typeof globalThis.describe === 'function'
  ? { describe: globalThis.describe, it: globalThis.it }
  : require('node:test');

const ROOT = path.resolve(__dirname, '..', '..');

describe('P3651 recent Homey diagnostic log fixes', () => {
  describe('1. PhysicalButtonMixin ZCL global frame pass-through & LevelControl filter', () => {
    const PhysicalButtonMixin = require(path.join(ROOT, 'lib/mixins/PhysicalButtonMixin'));
    const Mixed = PhysicalButtonMixin(class Base { log() {} error() {} });

    function makeDev() {
      const dev = Object.create(Mixed.prototype);
      const fired = [];
      dev.log = () => {};
      dev.error = () => {};
      dev._triggerPhysicalFlow = (g, p, meta) => fired.push({ g, p, meta });
      return { dev, fired };
    }

    it('never swallows ZCL global DefaultResponse (0x0B) or ReportAttributes (0x0A) on levelControl/onOff', () => {
      const { dev, fired } = makeDev();
      // Frame control 0x18 (server->client, disableDefaultResponse=1, frameType=0x00 global)
      // cmd 0x0B = Default Response (11), payload [0x04, 0x00] (moveToLevelWithOnOff, SUCCESS)
      const defaultRsp = Buffer.from([0x18, 0x42, 0x0B, 0x04, 0x00]);
      // Frame control 0x08 (server->client, frameType=0x00 global), cmd 0x0A = Report Attributes (10)
      const reportAttr = Buffer.from([0x08, 0x43, 0x0A, 0x00, 0x00, 0x20, 0x82]);
      // Frame control 0x18, cmd 0x01 = Read Attributes Response on OnOff cluster
      const readAttrRsp = Buffer.from([0x18, 0x44, 0x01, 0x00, 0x00, 0x00, 0x10, 0x01]);

      assert.equal(dev.onZigBeeMessage(1, 8, defaultRsp, {}), false, 'DefaultResponse on levelControl must pass through');
      assert.equal(dev.onZigBeeMessage(1, 8, reportAttr, {}), false, 'ReportAttributes on levelControl must pass through');
      assert.equal(dev.onZigBeeMessage(1, 6, defaultRsp, {}), false, 'DefaultResponse on onOff must pass through');
      assert.equal(dev.onZigBeeMessage(1, 6, readAttrRsp, {}), false, 'ReadAttributesResponse on onOff must pass through');
      assert.equal(fired.length, 0, 'No ghost physical button flow cards may fire for global ZCL frames');
    });

    it('still intercepts cluster-specific remote dimmer commands (step/move/stop) on levelControl', () => {
      const { dev, fired } = makeDev();
      // Frame control 0x01 (cluster-specific), TSN 0x10, cmd 0x02 (step)
      const stepFrame = Buffer.from([0x01, 0x10, 0x02, 0x00, 0x19, 0x01, 0x00]);
      // Frame control 0x01 (cluster-specific), TSN 0x11, cmd 0x01 (move -> long)
      const moveFrame = Buffer.from([0x01, 0x11, 0x01, 0x00, 0x32]);
      // Frame control 0x01 (cluster-specific), TSN 0x12, cmd 0x04 (moveToLevelWithOnOff -> not remote button)
      const moveToLevelFrame = Buffer.from([0x01, 0x12, 0x04, 0x80, 0x00, 0x00]);

      assert.equal(dev.onZigBeeMessage(1, 8, stepFrame, {}), true);
      assert.equal(dev.onZigBeeMessage(1, 8, moveFrame, {}), true);
      assert.equal(dev.onZigBeeMessage(1, 8, moveToLevelFrame, {}), false);
      assert.equal(fired.length, 2);
      assert.equal(fired[0].p, 'single');
      assert.equal(fired[1].p, 'long');
    });

    it('led_controller_dimmable marks software app commands on both onoff and dim listeners', () => {
      const src = fs.readFileSync(path.join(ROOT, 'drivers/led_controller_dimmable/device.js'), 'utf8');
      const matches = src.match(/this\.markAppCommand\(/g) || [];
      assert.ok(matches.length >= 2, 'led_controller_dimmable must call markAppCommand in onoff and dim listeners');
    });
  });

  describe('2. GlobalTimeSyncEngine mcuSyncTime schema fallback', () => {
    const GlobalTimeSyncEngine = require(path.join(ROOT, 'lib/tuya/GlobalTimeSyncEngine'));

    it('does not throw "utc is an unexpected property" when cluster only accepts { payloadSize, payload }', async () => {
      const logs = [];
      const calls = [];
      const mockDevice = {
        log: (...args) => logs.push(args.join(' ')),
        error: () => {},
        getSetting: () => '',
        getData: () => ({}),
        getStoreValue: () => null,
        setStoreValue: async () => {},
        driver: { manifest: { class: 'sensor' } },
      };
      const tuyaCluster = {
        mcuSyncTime: async (args) => {
          calls.push(args);
          if ('utc' in args) {
            throw new Error('tuya.mcuSyncTime: utc is an unexpected property');
          }
          if (!Buffer.isBuffer(args.payload)) {
            throw new Error('payload must be Buffer');
          }
          return true;
        },
      };
      const zclNode = { endpoints: { 1: { clusters: { tuya: tuyaCluster } } } };
      const engine = new GlobalTimeSyncEngine(mockDevice);
      const res = await engine.syncTime(zclNode, { force: true });
      assert.equal(res.success, true, 'syncTime must succeed using { payloadSize, payload }');
      assert.ok(calls.some((c) => Buffer.isBuffer(c.payload)), 'buffer payload schema must be sent');
      assert.ok(!logs.some((l) => l.includes('utc is an unexpected property')), 'no unexpected property error logged');
    });

    it('falls back cleanly to strict { utc, local } when cluster rejects payloadSize', async () => {
      const calls = [];
      const mockDevice = {
        log: () => {},
        error: () => {},
        getSetting: () => '',
        getData: () => ({}),
        getStoreValue: () => null,
        setStoreValue: async () => {},
        driver: { manifest: { class: 'sensor' } },
      };
      const tuyaCluster = {
        mcuSyncTime: async (args) => {
          calls.push(args);
          const keys = Object.keys(args);
          if (keys.includes('payloadSize') || keys.includes('epoch')) {
            throw new Error('unexpected property');
          }
          assert.equal(typeof args.utc, 'number');
          assert.equal(typeof args.local, 'number');
          return true;
        },
      };
      const zclNode = { endpoints: { 1: { clusters: { tuya: tuyaCluster } } } };
      const engine = new GlobalTimeSyncEngine(mockDevice);
      const res = await engine.syncTime(zclNode, { force: true });
      assert.equal(res.success, true);
      assert.ok(calls.some((c) => Object.keys(c).sort().join(',') === 'local,utc'));
    });
  });

  describe('3. DeviceIOFacade & HomeyCompensationLayer numeric vs named ZCL attrs', () => {
    const DeviceIOFacade = require(path.join(ROOT, 'lib/io/DeviceIOFacade'));
    const HomeyCompensationLayer = require(path.join(ROOT, 'lib/io/HomeyCompensationLayer'));

    it('DeviceIOFacade.readZcl skips SDK readAttributes for numeric attr IDs and uses raw path cleanly', async () => {
      let sdkCalled = false;
      let rawCalled = false;
      const logs = [];
      const mockDevice = {
        log: (...a) => logs.push(a.join(' ')),
        error: () => {},
        zclNode: {
          endpoints: {
            1: {
              clusters: {
                metering: {
                  ID: 0x0702,
                  readAttributes: async () => {
                    sdkCalled = true;
                    throw new Error('769 is not a valid attribute of metering');
                  },
                },
              },
            },
          },
        },
      };
      const io = new DeviceIOFacade(mockDevice);
      io.sendRaw = async (clusterId, buf) => {
        rawCalled = true;
        assert.equal(clusterId, 0x0702);
        assert.equal(buf.readUInt16LE(0), 0x0301);
        return true;
      };
      const out = await io.readZcl(1, 'metering', [0x0301, 0x0302]);
      assert.equal(sdkCalled, false, 'SDK readAttributes must not be called with numeric IDs');
      assert.equal(rawCalled, true, 'Raw read path must execute for numeric IDs');
      assert.equal(out?._rawReadIssued, true);
      assert.ok(!logs.some((l) => l.includes('769 is not a valid attribute')));
    });

    it('HomeyCompensationLayer passes string attribute names for metering_divisor_fix and electrical_current_divisor', async () => {
      const readCalls = [];
      const mockDevice = {
        log: () => {},
        error: () => {},
        io: {
          readZcl: async (ep, cluster, attrs) => {
            readCalls.push({ ep, cluster, attrs });
            return { ok: true };
          },
        },
      };
      const layer = new HomeyCompensationLayer(mockDevice);
      assert.equal(await layer.applyInitSequence('metering_divisor_fix', { endpoint: 1 }), true);
      assert.equal(await layer.applyInitSequence('electrical_current_divisor', { endpoint: 1 }), true);
      assert.deepEqual(readCalls[0], { ep: 1, cluster: 'metering', attrs: ['multiplier', 'divisor'] });
      assert.deepEqual(readCalls[1], { ep: 1, cluster: 'electricalMeasurement', attrs: ['acCurrentMultiplier', 'acCurrentDivisor'] });
    });
  });
});

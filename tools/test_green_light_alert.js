'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Controller } = require('../apps/green_light_alert/package/javascript/controller');

let now = 1000000;
const clock = Date.now;

function fixture(options = {}) {
    const calls = [];
    const availability = {};
    const signals = {
        hasNative: () => true,
        proxy: async (name) => ({ name }),
        onAvailable: async (proxy, fn) => {
            const type = proxy.name.split('.').pop();
            availability[type] = fn;
            fn(type !== 'IGPCommand' || !options.offline);
        },
        on: async () => {},
        watch: async (name, instance, handlers, log, opts) => {
            if (name.endsWith('.Vehicle2')) availability.speedLost = opts.onUnavailable;
            return {};
        },
        call: async (proxy, method) => {
            assert.strictEqual(method, 'requestGong');
            calls.push(now);
            if (options.fail) throw new Error('test gong unavailable');
        }
    };
    const c = new Controller({ signals, settings: { get: (name) => options[name] } });
    const speed = (kmh) => c.receiveSpeed({ speedVehicleCentreOfGravity: kmh * 64 });
    const raw = (id, color) => c.receiveRawLight({ trafficLightID: id, trafficLightColor: color });
    const display = (code) => c.receiveForesight({ dispForesightEvent: code });
    return { c, calls, availability, raw, speed, display };
}

async function checkSpeedReads() {
    const file = require.resolve('../apps/green_light_alert/package/javascript/kit/signals');
    const reads = [], speeds = [];
    let update, available, poll, stopped = false;
    const proxy = {
        init: async () => {},
        subscribeToAvailability: (fn) => { available = fn; },
        subscribe: (field) => { update = field.onReceive; },
        getValue: () => new Promise((resolve) => reads.push(resolve))
    };
    const config = { fields: { speed: { getter: true } } };
    const modules = { someip: { buildProxy: async () => proxy }, path,
        fs: { readFileSync: () => JSON.stringify(config) } };
    const sandbox = { __dirname: path.dirname(file), module: {}, require: (name) => modules[name],
        setImmediate, setInterval: (fn) => { poll = fn; }, clearInterval: () => { stopped = true; } };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
    const watch = await sandbox.module.exports.watch('Vehicle2', '1', { speed: (v) => speeds.push(v) },
        null, { pollMs: 1000, onUnavailable: () => speeds.push(null) });
    const flush = () => new Promise(setImmediate);
    available(true);
    await flush();
    poll();
    await flush();
    assert.strictEqual(reads.length, 1, 'one outstanding read per field');
    update(10);
    reads.shift()(0);
    await flush();
    poll();
    await flush();
    available(false);
    reads.shift()(0);
    await flush();
    available(true);
    await flush();
    reads.shift()(4);
    await flush();
    await watch.shutdown();
    update(0);
    assert(stopped);
    assert.deepStrictEqual(speeds, [10, null, 4], 'late replies never restore an obsolete stop');
}

async function test() {
    await checkSpeedReads();
    Date.now = () => now;
    const { c, calls, availability, raw, speed, display } = fixture();
    await c.start();
    raw(1, 1);
    raw(1, 3);
    assert.strictEqual(calls.length, 0, 'unknown speed');
    speed(0);
    raw(7, 1);
    raw(8, 3);
    display(15);
    assert.strictEqual(calls.length, 0, 'a different ID or display feed cannot consume a red');
    raw(7, 2);
    raw(7, 3);
    raw(7, 3);
    display(12);
    display(15);
    assert.strictEqual(calls.length, 1, 'same ID through yellow, one request for two feeds');
    await Promise.resolve();
    assert.strictEqual(c.soundStatus, 'Gong requested');

    now += 9000;
    speed(0);
    raw(7, 3);
    display(15);
    raw(63, 1);
    raw(63, 3);
    raw(undefined, 1);
    raw(undefined, 3);
    raw(' ', 1);
    raw(0, 3);
    raw(0, 1);
    availability.speedLost();
    speed(0);
    raw(0, 3);
    raw(7, 1);
    speed(3);
    speed(0);
    raw(7, 3);
    raw(8, 1);
    availability.TrafficLightRecognitionFrontCameraLegacy(false);
    availability.TrafficLightRecognitionFrontCameraLegacy(true);
    raw(8, 3);
    assert.strictEqual(calls.length, 1, 'old, anonymous or disconnected signals cannot retrigger');
    display(12);
    raw(7, 3);
    assert.strictEqual(calls.length, 1);
    display(16);
    assert.strictEqual(calls.length, 2, 'BMW display fallback');

    now += 9000;
    speed(0);
    raw(0, 1);
    now += 6000;
    raw(0, 3);
    speed(0);
    raw(0, 3);
    c.configureRaw('1', '1');
    raw(0, 1);
    raw(0, 1);
    assert.strictEqual(calls.length, 2, 'expired speed or invalid calibration');
    c.configureRaw('2', '4');
    raw(0, 2);
    raw(0, 4);
    assert.strictEqual(calls.length, 3, 'object ID zero and configured codes');

    const preview = fixture({ demo: 'on' });
    await preview.c.start();
    preview.speed(0);
    preview.raw(0, 1);
    preview.raw(0, 3);
    assert.strictEqual(preview.calls.length, 0, 'demo mode');
    for (const reason of ['ready', 'late', 'moving', 'red', 'invalid', 'closed', 'disconnect']) {
        const f = fixture({ offline: true });
        await f.c.start();
        f.speed(0);
        f.raw(0, 1);
        f.raw(0, 3);
        assert.strictEqual(f.c.soundStatus, 'Visual alert only');
        assert.strictEqual(f.calls.length, 0);
        now += reason === 'late' ? 2000 : 500;
        if (reason === 'moving') f.speed(5);
        if (reason === 'red') f.raw(0, 1);
        if (reason === 'invalid') f.raw(0, 15);
        if (reason === 'closed') f.c.close();
        if (reason === 'disconnect') f.availability.speedLost();
        f.availability.IGPCommand(true);
        f.availability.IGPCommand(true);
        assert.strictEqual(f.calls.length, reason === 'ready' ? 1 : 0, reason);
    }

    const failed = fixture({ fail: true });
    await failed.c.start();
    failed.speed(0);
    failed.display(12);
    failed.display(15);
    await Promise.resolve();
    assert.strictEqual(failed.c.soundStatus, 'Gong request failed');
    failed.availability.IGPCommand(true);
    assert.strictEqual(failed.calls.length, 1, 'no repeat after an uncertain delivery');
    assert.strictEqual(failed.c.history[0].title, failed.c.soundStatus);
    console.log('Green light: ID, speed, display, cooldown and gong recovery checks passed');
}

test().catch((err) => {
    console.error(err);
    process.exitCode = 1;
}).then(() => { Date.now = clock; });

'use strict';
// Engine Config's xDrive live (apps/live_adjustments/xdrive_live.js): the split taken only when valid, an xDrive
// car remembered, wheel slip against the four's average and front against rear above 5 km/h, steering and yaw.
//   node kit/tools/test_xdrive_live.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { XDriveLive } = require(path.join(__dirname, '..', '..', 'apps', 'live_adjustments', 'xdrive_live'));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };
const near = (a, b) => Math.abs(a - b) < 0.01;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xdl-'));
const h = {};
const ctx = { log: { info() {}, warn() {} }, dataDir: dir, signals: { watch: async (i, inst, fns) => { Object.assign(h, fns); return {}; } } };
let d = { speed: 0, gLat: 0.31, gLong: -0.12 };
let sample;
const car = { data: () => d, onSample(fn) { sample = fn; } };
const swap = (raw) => ((raw & 255) << 8) | (raw >> 8);
const wheel = (speed) => swap(32767 + speed);

(async () => {
    const x = new XDriveLive(ctx, car);
    x.start();
    x.read(true);
    await new Promise(setImmediate);
    sample(d);
    ok(near(x.view().max.lat, 0.31) && near(x.view().max.brake, 0.12), 'peaks from the live car sample');
    h.basicDataSet({ valueDistributionLongitudinalTorqueRearAxisFrontAxis: 6000, qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis: 'SIGNALWERT_IST_UNGUELTIG' });
    ok(x.view().rear === null && !x.seen, 'an invalid split: none');
    h.basicDataSet({ valueDistributionLongitudinalTorqueRearAxisFrontAxis: 6000, qualifierValueDistributionLongitudinalTorqueRearAxisFrontAxis: 'SIGNALWERT_IST_GUELTIG' });
    ok(near(x.view().rear, 60) && x.seen, '60 % to the rear: an xDrive car');
    ok(new XDriveLive(ctx, car).seen, 'remembered for the next start');
    const speeds = { actualValueRPMWheelFLH: wheel(1000), actualValueRPMwheelFRH: wheel(1000),
        actualValueRPMWheelRLH: wheel(1100), actualValueRPMWheelRRH: wheel(900) };
    h.ActualValueRPMWheel(speeds);
    ok(x.view().wheels === null, 'standing: no slip');
    d = Object.assign({}, d, { speed: 40 });
    h.ActualValueRPMWheel(speeds);
    const v = x.view();
    ok(near(v.wheels.RL, 10) && near(v.wheels.RR, -10) && near(v.wheels.FL, 0) && near(v.axle, 0), 'slip against the average, front against rear');
    ok(near(v.max.slip, 10), 'peak wheel slip while moving');
    x.reset();
    ok(x.view().max.slip === null && x.view().max.lat === null, 'clear peaks');
    h.ActualSteeringAngleDriver({ actualValueSteeringAngleDriver: swap(31768) });
    h.statusYawVelocityVehicle({ yawVelocityVehicle: 32768 + 1000 });
    ok(near(x.view().steer, -43.91) && near(x.view().yaw, 5), 'steering and yaw scaled');
    h.actualSteeringAngleDriverNoCRC({ actualValueSteeringAngleDriver: 32768 });
    h.ActualSteeringAngleDriver({ actualValueSteeringAngleDriver: swap(31768) });
    ok(near(x.view().steer, 0.04), 'current plain steering signal takes precedence');
    ok(near(x.view().gLat, 0.31), 'g from the car');
    d = Object.assign({}, d, { demo: true });
    ok(x.view().gLat === null, 'never the demo drive');
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('xdrive live: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})();

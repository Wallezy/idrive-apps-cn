'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const js = path.resolve(__dirname, '../apps/cluster_metrics/package/javascript');
const { EnhancedNavigation, mapTarget } = require(path.join(js, 'enhanced_navigation'));
const { SignalHub } = require(path.join(js, 'signals'));
const { OverlayRenderer } = require(path.join(js, 'overlay_renderer'));
const vendor = require(path.join(js, 'cards_pro/dashboard_cards'));
const bitmap = require(path.join(js, 'cards_pro/speed_bitmap'));
const report = 'layer 42 video of waze-on-cluster on panel, map z 0: shown\n';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'enhanced-nav-test-'));
let checks = 0;
function check(title, run) {
    run();
    checks++;
    console.log('PASS ' + title);
}
function harness() {
    const dir = fs.mkdtempSync(path.join(root, 'case-'));
    const mapFile = path.join(dir, 'waze.json');
    const renderFile = path.join(dir, 'render.txt');
    fs.writeFileSync(mapFile, JSON.stringify({ state: 'showing', target: 'panel', cluster: 1 }));
    fs.writeFileSync(renderFile, report);
    const pending = [], refs = new Map(), presented = [];
    let next = 0;
    const cr = {
        ready: true,
        image(params) { refs.set(++next, { params }); return next; },
        pixels(ref, unused, pixels) { refs.get(ref).pixels = Buffer.from(pixels); return true; },
        set(ref, params) { Object.assign(refs.get(ref).params, params); },
        drop(ref) { refs.delete(ref); },
    };
    const card = { name: 'turn', source: 'navigation', x: 100, y: 50, width: 200, height: 100 };
    const style = { width: 4, height: 2, map: { x: 352, y: 12, w: 4, h: 2 } };
    let detected = { turn: card, subturn: null, eta: Object.assign({}, card, { name: 'eta' }) };
    let now = 1000;
    const adapter = new EnhancedNavigation({
        mapStatusPath: mapFile, renderStatusPath: renderFile, runtimeDir: dir,
        now: () => now,
        onVisual: (name) => presented.push(name),
        vendor: {
            appearance: { turn: style, subturn: style, eta: style },
            findCards: () => detected,
            acquirePixels: () => Buffer.alloc(32, 255),
            renderCard: (frame, source, target, pixels) => pixels,
            shouldHoldVisualJump: () => false,
        },
        execFile(command, args, options, done) {
            assert.strictEqual(command, '/usr/bin/winston-grabber');
            assert.deepStrictEqual(args.slice(0, 4), ['-s', 'center', '-n', '1']);
            assert(options.timeout <= 1500);
            const capture = { file: args[4], done, killed: false };
            pending.push(capture);
            return { kill() { capture.killed = true; } };
        },
    });
    const context = { cr, now, mode: 'auto', enabled: true, showTurn: true, showEta: true,
        protocolTurn: false, protocolEta: false, fullscreenSpeed: false, speedUnit: 'km/h' };
    function tick(extra) {
        now += 250;
        Object.assign(context, extra || {}, { now });
        return adapter.update(Object.assign({}, context));
    }
    function finish(bytes, error) {
        const capture = pending.shift();
        assert(capture, 'A screenshot was requested');
        if (!error) fs.writeFileSync(capture.file, Buffer.alloc(bytes === undefined ? 1920 * 720 * 4 : bytes));
        capture.done(error || null);
    }
    return { adapter, cr, refs, pending, context, presented, tick, finish, dir, renderFile,
        setDetected(value) { detected = value; } };
}

(async () => {
    check('published map status works with unchanged mtime and requires an actual shown video layer', () => {
        const status = { state: 'showing', target: 'panel', cluster: 1 };
        assert.strictEqual(mapTarget(status, report), 'panel');
        for (const extra of [{ state: 'idle' }, { hosted: true }, { cluster: 0 }, { enabled: false }]) {
            assert.strictEqual(mapTarget(Object.assign({}, status, extra), report), '');
        }
        assert.strictEqual(mapTarget(status, report.replace('shown', 'hidden')), '');
        assert.strictEqual(mapTarget(status, ''), '');
    });
    check('automatic fallback confirms frames and switches each card back to protocol independently', () => {
        const h = harness();
        try {
            h.tick(); h.finish();
            assert.strictEqual(h.refs.size, 0);
            h.tick(); h.finish();
            assert(h.adapter.layers.turn.shown && h.adapter.layers.eta.shown);
            assert.deepStrictEqual(h.presented, ['turn', 'eta']);
            for (const layer of h.refs.values()) {
                assert.strictEqual(layer.params.contend, false);
                assert.strictEqual(layer.params.yield, true);
                assert(layer.params.x + layer.params.w < 1378);
            }
            h.tick({ protocolTurn: true });
            assert(!h.adapter.layers.turn && h.adapter.layers.eta.shown);
            h.finish();
            h.tick({ protocolEta: true });
            assert.strictEqual(h.refs.size, 0);
            assert.strictEqual(h.pending.length, 0);
        } finally { h.adapter.close(); }
    });
    check('mode changes and disconnects cancel in-flight screenshots and remove temporary data', () => {
        const h = harness();
        h.tick();
        const capture = h.pending[0];
        h.tick({ mode: 'protocol' });
        assert(capture.killed);
        h.finish();
        assert.strictEqual(h.refs.size, 0);
        assert.strictEqual(h.adapter.captureDir, null);
        h.tick({ mode: 'visual' }); h.finish();
        h.tick(); h.finish();
        assert(h.refs.size > 0);
        fs.writeFileSync(h.renderFile, report.replace('shown', 'hidden'));
        h.tick();
        assert.strictEqual(h.refs.size, 0);
        h.adapter.close();
        assert(!fs.readdirSync(h.dir).some((name) => name.indexOf('cluster-nav-') === 0));
    });
    check('failed and wrong-size captures clear visual cards and retry with a delay', () => {
        const h = harness();
        try {
            h.tick(); h.finish(); h.tick(); h.finish();
            assert(h.refs.size > 0);
            h.tick(); h.finish(32);
            assert.strictEqual(h.refs.size, 0);
            h.tick();
            assert.strictEqual(h.pending.length, 0);
            h.tick();
            // Advance through the retry window using the normal render ticks.
            h.tick(); h.tick();
            assert.strictEqual(h.pending.length, 1);
            h.finish(undefined, Object.assign(new Error('not installed'), { code: 'ENOENT' }));
            assert.strictEqual(h.adapter.status, '车机未提供截图工具');
        } finally { h.adapter.close(); }
    });
    check('fullscreen speed displays only fresh metric samples on a live fullscreen map', () => {
        const h = harness();
        try {
            h.tick({ mode: 'protocol', fullscreenSpeed: true, speedKmh: 88, speedAt: 1000 });
            assert(h.adapter.layers.speed);
            assert.strictEqual(h.pending.length, 0);
            h.tick({ speedAt: -4000 });
            assert(!h.adapter.layers.speed);
            h.tick({ speedAt: h.context.now, speedUnit: 'mph' });
            assert(h.adapter.layers.speed, 'The separate km/h readout matches its own label');
            h.tick({ speedAt: h.context.now, speedUnit: 'km/h', speedKmh: 0 });
            const ref = h.adapter.layers.speed.ref;
            h.adapter.refused(ref);
            h.tick();
            assert(!h.adapter.layers.speed);
            h.tick({ enabled: false });
            assert.strictEqual(h.refs.size, 0);
        } finally { h.adapter.close(); }
    });
    check('bundled Benn modules load without starting a service and generate real bitmap pixels', () => {
        const black = Buffer.alloc(1920 * 720 * 4);
        const found = vendor.findCards(black);
        assert(!found.turn && !found.eta && !found.subturn);
        const pixels = bitmap.buildImage(88);
        assert.strictEqual(pixels.length, bitmap.width * bitmap.height * 4);
        assert(pixels.some((value, index) => index % 4 === 3 && value > 0));
        const notice = fs.readFileSync(path.join(js, 'cards_pro/NOTICE'), 'utf8');
        assert(notice.includes('Benn') && notice.includes('GPL-3.0-or-later'));
        assert(fs.existsSync(path.join(js, 'cards_pro/LICENSE')));
    });
    check('the application renderer uses visual fallback and releases it when display is disabled', () => {
        const h = harness();
        const renderer = new OverlayRenderer({ allowPanel: true, confDir: h.dir,
            wazeStatusPath: path.join(h.dir, 'waze.json') });
        renderer.enhanced.close();
        renderer.enhanced = h.adapter;
        renderer.cr = h.cr;
        const model = {
            units: { distUnit: 'km', speedUnit: 'km/h', tempUnit: 'C' },
            profile: { mode: 'ice', vehicleType: 'ice' }, efficiency: {},
            telemetry: { stage: 'P', speedKmh: 88, speedSampleAt: 1000, hudNav: {
                routeActive: true,
                cardTurn: { kind: 'turn', dir: 'RIGHT', dist: '696', unit: 'm', road: '南京东路' },
                eta: { text: '00:38', remainSec: 540, remainMeters: 6200 },
            } },
        };
        const settings = { enabled: true, displayTarget: 'cluster', clusterTurnCard: true,
            clusterEtaPill: true, navCardSource: 'visual', fullscreenSpeed: true };
        try {
            renderer.render(model, settings, 1000); h.finish();
            renderer.render(model, settings, 1500); h.finish();
            renderer.render(model, settings, 1750);
            assert(!renderer.layers.guidance_turn_card.visible && !renderer.layers.eta_pill.visible);
            assert(renderer.lastSummary.fullscreenSpeedActive);
            assert(h.adapter.layers.speed && h.adapter.layers.turn.shown);
            fs.writeFileSync(path.join(h.dir, 'waze.json'), JSON.stringify({
                state: 'showing', target: 'panel', cluster: 1, turn_card: 'top',
            }));
            let now = 2500;
            for (const mode of ['protocol', 'auto', 'visual']) {
                renderer.render(model, Object.assign({}, settings, { navCardSource: mode }), now);
                assert(!renderer.layers.guidance_turn_card.visible && !renderer.layers.eta_pill.visible,
                    mode + ': protocol cards yield to the native navigation card');
                assert(!h.adapter.layers.turn && !h.adapter.layers.eta,
                    mode + ': visual cards yield to the native navigation card');
                if (h.pending.length) h.finish();
                now += 750;
            }
            renderer.render(model, Object.assign({}, settings, { enabled: false }), now);
            assert(!renderer.lastSummary.fullscreenSpeedActive);
            assert.strictEqual(Object.keys(h.adapter.layers).length, 0);
            if (h.pending.length) h.finish();
        } finally {
            // The test renderer uses an in-memory compositor connection.
            h.cr.close = function () {};
            renderer.close();
        }
    });

    const handlers = {};
    let getCalls = 0, resolveRead;
    const spec = JSON.parse(fs.readFileSync(path.join(js, 'kit/app-spec.json')));
    const hub = new SignalHub({ spec, settings: { values: { demo: 'off' }, get: () => 'off' },
        log: { info() {}, warn() {} }, signals: {
            watch(iface, instance, fields) {
                if (iface.indexOf('Vehicle2') >= 0) Object.assign(handlers, fields);
                return Promise.resolve({ available: true,
                    proxy: { getValue(field) { if (field !== "statusCarSpeed2") return Promise.resolve(null); getCalls++; return new Promise((resolve) => { resolveRead = resolve; }); } },
                    shutdown() {},
                });
            },
        } });
    try {
        hub.start();
        await Promise.resolve();
        handlers.statusCarSpeed2({ speedVehicleCentreOfGravity: 6400 });
        assert.strictEqual(hub.live.speedKmh, 100);
        assert(hub.snapshot(Date.now()).speedSampleAt > 0);
        hub.refreshSpeed(1000); hub.refreshSpeed(1250);
        await new Promise((resolve) => setImmediate(resolve));
        assert.strictEqual(getCalls, 1);
        handlers.statusCarSpeed2({ speedVehicleCentreOfGravity: 3200 });
        resolveRead({ speedVehicleCentreOfGravity: 6400 });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        assert.strictEqual(hub.live.speedKmh, 50, 'A late getter cannot overwrite a newer event');
        handlers.statusCarSpeed2({ speedVehicleCentreOfGravity: 65535 });
        assert.strictEqual(hub.live.speedSampleAt, null);
        hub.refreshSpeed(3000);
        await new Promise((resolve) => setImmediate(resolve));
        hub.stop();
        resolveRead({ speedVehicleCentreOfGravity: 6400 });
        await Promise.resolve(); await Promise.resolve();
        assert.strictEqual(hub.live.speedKmh, 50, 'Shutdown ignores a late getter');
        checks++;
        console.log('PASS fresh speed timestamps, serialized polling, event precedence and shutdown');
    } finally { hub.stop(); }
    console.log('Enhanced navigation integration: ' + checks + ' checks passed (host simulation).');
})().catch((err) => { console.error(err); process.exitCode = 1; }).then(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

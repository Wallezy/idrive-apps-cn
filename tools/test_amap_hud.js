'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const app = process.argv[2];
const cp = require('child_process');
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'amap-hud-'));
try {
    const test = path.join(tmp, 'policy');
    cp.execFileSync('c++', ['-std=c++17', path.join(__dirname, '../native/xu-amap-hud/test/policy.cpp'), '-o', test]);
    cp.execFileSync(test, [tmp]);
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
const src = fs.readFileSync(path.join(app, 'src/xu_amap_hud.js'), 'utf8');
const ui = fs.readFileSync(path.join(app, 'package/rhmiData/uiDescriptions/ID7/uiDescription.json'), 'utf8');
assert(!/xahDebugLog|toggle_log|someip_probe|bmw_captures|toggle_screenshots|xahScreenshots/.test(src + ui));
const manifest = require('./oap_link').readManifest(app);
for (const match of src.matchAll(/require\('(\.\/[^']+)'\)/g)) {
    assert(manifest.modules.includes('src/' + match[1].slice(2)), 'unlinked module ' + match[1]);
}
const standing = [];
let uptime = 15;
const stub = {
    process: { uptime: () => uptime },
    require(id) {
        if (id === './hud_claim.js') return { HudClaim: { standing(name, on) {
            assert.strictEqual(name, 'xu_amap_hud');
            standing.push(on);
        } } };
        if (id.endsWith('/OnlineApp.js')) return class {};
        if (id.endsWith('/logging')) return { getSDKLogger: () => ({}) };
        return {};
    }
};
const prototype = vm.runInNewContext(src.slice(0, src.indexOf('const app = new AmapHudControlApp')) +
    'AmapHudControlApp.prototype', stub);
const uiValues = {};
const panel = {
    _rhmiReady: true,
    _writeText(key, value) { uiValues[key] = value; },
    _setSelected(key, value) { uiValues[key] = value; }
};
function render(status) {
    panel._daemonStatus = status;
    prototype._render.call(panel);
    return uiValues.xahState;
}
assert(render(null).includes('未连接'));
assert.strictEqual(uiValues.xahEnable, false);
assert(render({ enabled: false }).includes('已关闭'));
assert(render({ enabled: true, reverse: true }).includes('倒车'));
assert(render({ enabled: true, hud_target: 'unsupported' }).includes('800×480'));
assert(render({ enabled: true, hud_blocked: true }).includes('自动恢复'));
assert(!render({ enabled: true, hud_connected: true }).includes('自动恢复'));
for (const key of Object.keys(uiValues)) assert(ui.includes('"' + key + '"'), key);

const subscriptions = [];
const lifecycle = {
    _startSomeipSpeedWatch() { subscriptions.push('speed'); },
    _startPowertrainDiscovery() { subscriptions.push('rpm'); },
    _startAmbientLightBridge() { subscriptions.push('ambient'); },
    _applyAmbientTarget(mode) { this.ambient = mode; }
};
function status(msg) { prototype._onHudStatus.call(lifecycle, msg); }
const active = { enabled: true, hud_connected: true };
status({ enabled: false });
status({ ...active, hud_blocked: true });
assert.deepStrictEqual(subscriptions, []);
status(active);
status(active);
assert.deepStrictEqual(subscriptions, ['speed']);
status({ ...active, show_tach: true, ambient_sync: true, ambient_state: 'overspeed_red' });
assert.strictEqual(lifecycle.ambient, 'overspeed_red');
status({ ...active, hud_blocked: true });
assert.strictEqual(lifecycle.ambient, 'restore');
status(null);
assert.deepStrictEqual(standing, [false, true, false]);
assert.deepStrictEqual(subscriptions, ['speed', 'rpm', 'ambient']);

// Entering the control app hides the map while a CarPlay route can still run.
const settings = { ...active, scene: 'NotAmap', show_turn: true, hud_target: 'idle' };
const turn = { ...settings, scene: 'Navigating', turn_dist: 16, hud_target: 'shown' };
function showSettings(st = settings) {
    status(st);
    panel._turnShownUntil = lifecycle._turnShownUntil;
    return render(st);
}
const components = JSON.parse(ui).containers['1'].components;
assert(components['20'].rows[0].Text.value.includes('中控需显示 CarPlay 高德地图（全屏或分屏）'));
const layout = fs.readFileSync(path.join(app, 'package/rhmiData/uiDescriptions/ID7/application.xml'), 'utf8');
const order = Array.from(layout.matchAll(/<component id="(\d+)"/g), m => components[m[1]].name);
assert.deepStrictEqual(order.slice(1, 4), ['xahHeader', 'xahEnable', 'xahState']);
assert(showSettings().includes('导航增强暂停，切回自动恢复'));
for (const sample of [{ ...turn, hud_target: 'idle' }, { ...turn, turn_dist: -1 },
    { ...turn, turn_dist: null }, { ...turn, scene: 'Cruise' }, { ...turn, show_turn: false }]) {
    status(sample);
    assert(!showSettings().includes('已识别转向'));
}
status(turn);
uptime += 59;
assert(showSettings().includes('已识别转向'));
assert(!uiValues.xahLive.includes('16m'));
uptime += 1;
assert(!showSettings().includes('已识别转向'));
for (const stop of [{ enabled: false }, { reverse: true }, { hud_blocked: true },
    { hud_connected: false }, { paused: true }, { hud_target: 'unsupported' }, { show_turn: false }]) {
    status(turn);
    assert(!showSettings({ ...settings, ...stop }).includes('切回'));
    assert(!showSettings().includes('已识别转向'));
}
status(turn);
status(null);
assert(!showSettings().includes('已识别转向'));

const sent = [];
const panelSocket = { _daemonStatus: active, _sock: { write(line) { sent.push(JSON.parse(line)); } } };
prototype._sendCmd.call(panelSocket, { cmd: 'reverse', active: true });
prototype._sendCmd.call(panelSocket, { cmd: 'powertrain', rpm: 800 });
panelSocket._daemonStatus = { enabled: false };
prototype._sendCmd.call(panelSocket, { cmd: 'reverse', active: false });
assert.deepStrictEqual(sent, [{ cmd: 'reverse', active: true }]);

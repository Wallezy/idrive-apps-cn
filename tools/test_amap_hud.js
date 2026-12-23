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
assert(!/xahDebugLog|toggle_log|someip_probe|bmw_captures/.test(src + ui));
const stub = {
    require(id) {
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
assert(render({ enabled: true, hud_target: 'unsupported' }).includes('800×480'));
assert(render({ enabled: true, hud_blocked: true }).includes('自动恢复'));
assert(!render({ enabled: true, hud_connected: true }).includes('自动恢复'));
for (const key of Object.keys(uiValues)) assert(ui.includes('"' + key + '"'), key);

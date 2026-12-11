// SPDX-License-Identifier: GPL-3.0-only
// Navigation artwork and detection: Benn, BMW-iD7-CarPlay-Cards-Pro.
// CN lifecycle, protocol fallback and renderer integration: Wallezy.
'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const FRAME_BYTES = 1920 * 720 * 4;
const CARD_NAMES = ['turn', 'subturn', 'eta'];
const PANEL_RECTS = {
    turn: { x: 760, y: 18, w: 400, h: 96 },
    subturn: { x: 760, y: 118, w: 400, h: 46 },
    eta: { x: 680, y: 628, w: 560, h: 40 },
};

// A fresh renderer connection plus its actual Waze video layer establishes
// liveness. status.json's mtime is not a heartbeat: unchanged states stay put.
function mapTarget(status, report) {
    if (!status || status.state !== 'showing' || status.hosted ||
        status.cluster === 0 || status.cluster === false ||
        status.cluster_enabled === false || status.enabled === false ||
        ['map', 'panel'].indexOf(status.target) < 0) return '';
    const target = status.target;
    const pattern = new RegExp('^layer \\d+ video of waze-on-cluster on ' +
        target + ',[^\\n]*: shown(?:\\s|$)', 'm');
    return pattern.test(report) ? target : '';
}

function wantsVisual(mode, enabled, protocolAvailable) {
    return enabled && (mode === 'visual' || (mode === 'auto' && !protocolAvailable));
}

class EnhancedNavigation {
    constructor(opts) {
        const o = opts || {};
        this.fs = o.fs || fs;
        this.execFile = o.execFile || cp.execFile;
        this.now = o.now || Date.now;
        this.log = o.log || { info() {}, warn() {} };
        this.mapStatusPath = o.mapStatusPath || '/run/waze-on-cluster/status.json';
        this.renderStatusPath = o.renderStatusPath || '/run/cluster-render/status.txt';
        this.runtimeDir = o.runtimeDir || '/dev/shm';
        this.onVisual = o.onVisual || function () {};
        this.vendor = o.vendor || null;
        this.speedBitmap = o.speedBitmap || null;
        this.ctx = {};
        this.layers = {};
        this.child = null;
        this.captureDir = null;
        this.frame = null;
        this.generation = 0;
        this.target = '';
        this.lastFrameAt = 0;
        this.nextCaptureAt = 0;
        this.nextSpeedAt = 0;
        this.failures = 0;
        this.closed = false;
        this.status = '关闭';
        this.credited = false;
    }

    _readTarget() {
        try {
            const raw = this.fs.readFileSync(this.mapStatusPath, 'utf8');
            const report = this.fs.readFileSync(this.renderStatusPath, 'utf8');
            if (raw.length > 16384 || report.length > 262144) return '';
            return mapTarget(JSON.parse(raw), report);
        } catch (_) { return ''; }
    }

    _drop(name) {
        const layer = this.layers[name];
        if (layer && layer.ref && layer.cr) layer.cr.drop(layer.ref);
        delete this.layers[name];
    }

    _clearCards() { CARD_NAMES.forEach((name) => this._drop(name)); }

    _invalidate() {
        this.generation++;
        this._clearCards();
        this._drop('speed');
        this.lastFrameAt = 0;
        if (this.child) this.child.kill('SIGKILL');
    }

    _cleanupCapture() {
        if (!this.captureDir) return;
        try { this.fs.unlinkSync(path.join(this.captureDir, 'center.rgb')); } catch (_) {}
        try { this.fs.rmdirSync(this.captureDir); } catch (_) {}
        this.captureDir = null;
        this.frame = null;
    }

    update(context) {
        if (this.closed) return { turn: false, eta: false };
        const old = this.ctx;
        const c = this.ctx = context;
        const ready = c.enabled && c.cr && c.cr.ready;
        const target = ready ? this._readTarget() : '';
        if (target !== this.target || old.cr !== c.cr || old.mode !== c.mode ||
            old.enabled !== c.enabled || old.dx !== c.dx || old.dy !== c.dy) {
            this._invalidate();
            this.target = target;
        }
        const turn = wantsVisual(c.mode, c.showTurn, c.protocolTurn);
        const eta = wantsVisual(c.mode, c.showEta, c.protocolEta);
        if (!turn) { this._drop('turn'); this._drop('subturn'); }
        if (!eta) this._drop('eta');
        if (this.lastFrameAt && (c.now < this.lastFrameAt || c.now - this.lastFrameAt > 1000)) this._clearCards();

        this._speed(target);
        if (target && (turn || eta)) {
            if (!this.credited) {
                this.log.info('感谢 Benn · BMW-iD7-CarPlay-Cards-Pro · GPL-3.0-or-later · ' +
                    'https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro');
                this.credited = true;
            }
            if (!this.child && c.now >= this.nextCaptureAt) this._capture();
        } else {
            this._clearCards();
            if (this.child) this.child.kill('SIGKILL');
            else this._cleanupCapture();
            this.status = !c.enabled ? '关闭' : (!target ? '等待仪表地图' : '使用协议卡片');
        }
        return { turn: Boolean(this.layers.turn && this.layers.turn.shown),
            eta: Boolean(this.layers.eta && this.layers.eta.shown) };
    }

    _capture() {
        const generation = this.generation;
        const target = this.target;
        try {
            if (!this.vendor) this.vendor = require('./cards_pro/dashboard_cards');
            if (!this.captureDir) this.captureDir = this.fs.mkdtempSync(path.join(this.runtimeDir, 'cluster-nav-'));
            if (!this.frame) this.frame = Buffer.alloc(FRAME_BYTES);
            const file = path.join(this.captureDir, 'center.rgb');
            try { this.fs.unlinkSync(file); } catch (_) {}
            this.child = this.execFile('/usr/bin/winston-grabber', ['-s', 'center', '-n', '1', file], {
                env: Object.assign({}, process.env, { XDG_RUNTIME_DIR: '/run/wayland', WAYLAND_DISPLAY: 'wayland-0' }),
                timeout: 1150, killSignal: 'SIGKILL', maxBuffer: 32768,
            }, (err) => {
                this.child = null;
                try {
                    if (this.closed || generation !== this.generation || !this.ctx.enabled ||
                        !this.ctx.cr || !this.ctx.cr.ready || target !== this._readTarget()) return;
                    if (err) throw err;
                    this._readFrame(file);
                    const detected = this.vendor.findCards(this.frame);
                    const c = this.ctx;
                    this._present('turn', wantsVisual(c.mode, c.showTurn, c.protocolTurn) ? detected.turn : null);
                    this._present('subturn', this.layers.turn && this.layers.turn.shown ? detected.subturn : null);
                    this._present('eta', wantsVisual(c.mode, c.showEta, c.protocolEta) ? detected.eta : null);
                    this.lastFrameAt = this.now();
                    this.failures = 0;
                    this.nextCaptureAt = this.now() + 200;
                    this.status = this.layers.turn || this.layers.eta ? '增强卡片已识别' : '未识别到导航卡片';
                } catch (error) {
                    this._failed(error);
                } finally {
                    try { this.fs.unlinkSync(file); } catch (_) {}
                    if (this.closed || generation !== this.generation || !this.ctx.enabled) this._cleanupCapture();
                }
            });
        } catch (err) {
            this.child = null;
            this._failed(err);
            this._cleanupCapture();
        }
    }

    _readFrame(file) {
        const fd = this.fs.openSync(file, 'r');
        try {
            if (this.fs.fstatSync(fd).size !== FRAME_BYTES) throw new Error('中控截图尺寸不支持（需要 1920×720）');
            let offset = 0;
            while (offset < FRAME_BYTES) {
                const count = this.fs.readSync(fd, this.frame, offset, FRAME_BYTES - offset, offset);
                if (!count) throw new Error('中控截图不完整');
                offset += count;
            }
        } finally { this.fs.closeSync(fd); }
    }

    _failed(err) {
        this._clearCards();
        this.failures++;
        this.nextCaptureAt = this.now() + Math.min(30000, 1000 * Math.pow(2, Math.min(this.failures - 1, 5)));
        this.status = err.code === 'ENOENT' ? '车机未提供截图工具' : '增强卡片暂不可用';
        if (this.failures === 1 || this.failures % 10 === 0) this.log.warn(this.status + ': ' + err.message);
    }

    _present(name, card) {
        if (!card) { this._drop(name); return; }
        const c = this.ctx;
        const style = this.vendor.appearance[name];
        // Mutable detector descriptors are compared by their geometry, not identity.
        const key = [card.source, card.name, card.x, card.y, card.width, card.height, card.format].join('/');
        let layer = this.layers[name];
        if (!layer || layer.key !== key) {
            this._drop(name);
            this.layers[name] = { key, cr: c.cr, previous: null, ref: 0, shown: false };
            return; // A second matching frame confirms the source layout.
        }
        const pixels = this.vendor.renderCard(this.frame, card, this.target,
            this.vendor.acquirePixels(name, style, layer.previous));
        if (!pixels) { this._drop(name); return; }
        if (name === 'turn' && this.vendor.shouldHoldVisualJump(layer, pixels, style.width, style.height)) return;
        if (!layer.ref) {
            const rect = Object.assign({}, this.target === 'panel' ? PANEL_RECTS[name] : style.map);
            rect.x += c.dx || 0; rect.y += c.dy || 0;
            layer.ref = c.cr.image(Object.assign({ target: this.target, klass: 'overlay', z: 16,
                visible: false, contend: false, yield: true, iw: style.width, ih: style.height }, rect));
        }
        if (!layer.ref) return;
        if (!layer.previous || !layer.previous.equals(pixels)) {
            if (c.cr.pixels(layer.ref, null, pixels) === false) { this._drop(name); return; }
        }
        this.onVisual(name);
        c.cr.set(layer.ref, { visible: true });
        layer.previous = pixels;
        layer.shown = true;
    }

    _speed(target) {
        const c = this.ctx;
        const validSpeed = typeof c.speedKmh === 'number' && isFinite(c.speedKmh) && c.speedKmh >= 0 && c.speedKmh <= 400 &&
            typeof c.speedAt === 'number' && c.now >= c.speedAt && c.now - c.speedAt <= 3000;
        // The upstream bitmap contains km/h. An imperial display retains the
        // vehicle's native speed readout rather than relabelling km/h as mph.
        if (!c.fullscreenSpeed || target !== 'panel' || !validSpeed || c.speedUnit === 'mph') {
            this._drop('speed'); return;
        }
        if (c.now < this.nextSpeedAt) return;
        if (!this.speedBitmap) this.speedBitmap = require('./cards_pro/speed_bitmap');
        let layer = this.layers.speed;
        const bitmap = this.speedBitmap;
        const value = Math.round(c.speedKmh);
        if (!layer) {
            const ref = c.cr.image({ target: 'panel', klass: 'overlay', z: 16,
                x: 452 - Math.floor(bitmap.width / 2) + (c.dx || 0), y: bitmap.y + (c.dy || 0),
                w: bitmap.width, h: bitmap.height, iw: bitmap.width, ih: bitmap.height,
                visible: false, contend: false, yield: true });
            if (!ref) return;
            layer = this.layers.speed = { ref, cr: c.cr, value: -1 };
        }
        if (layer.value !== value) {
            if (c.cr.pixels(layer.ref, null, bitmap.buildImage(value)) === false) { this._drop('speed'); return; }
            layer.value = value;
        }
        c.cr.set(layer.ref, { visible: true });
    }

    refused(ref) {
        Object.keys(this.layers).forEach((name) => {
            if (this.layers[name].ref === ref) {
                this._drop(name);
                if (name === 'speed') this.nextSpeedAt = this.now() + 3000;
            }
        });
        this.nextCaptureAt = this.now() + 3000;
    }

    disconnect() {
        this._invalidate();
        this.target = '';
        if (!this.child) this._cleanupCapture();
    }

    close() {
        this.closed = true;
        this.disconnect();
    }
}

module.exports = { EnhancedNavigation, mapTarget, wantsVisual, PANEL_RECTS };

require('./app.js');
// 汉化：抖音 小白科技杂物社 · BiliBili 小白151 · GitHub JackieZ123430
// https://github.com/JackieZ123430/alexp50-bmw-apps-cn
'use strict';

const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const Reader = require('./reader');
const D = require('./dpf');
const C = require('./catalog');
const DEMO = require('./demo');
const Sport = require('./sport');

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const reader = new Reader(ctx);
        const car = new Car(ctx, ['speed', 'temps']);
        const demo = () => settings.get('demo') === 'on';
        const target = () => Number(settings.get('regenTarget')) || 6;
        let estimator = new D.RegenEstimator(target()), wasDemo = demo(), page = 0;

        function wanted() {
            const ids = ['44BB', '467E', '44BE', '4502', '44ED', '44BA', '44B9', '44EF'];
            if (page <= 2 || page === 4 || page === 6) ids.push(...C.HISTORY);
            if (page === 3 || page === 4 || page === 6) ids.push(...C.HEALTH);
            reader.setWanted(ids);
        }

        function open(i) {
            if (i === page && !demo()) reader.refresh();
            page = i;
            wanted();
        }

        ui.onClick('BTN_PAGE', () => open((page + 1) % Sport.count));
        ui.onClick('BTN_ACTION', () => { if (!demo()) reader.refresh(); });
        ctx.onTab((i, closedSheet) => { if (i !== page || !closedSheet) open(i); });
        ctx.hideButton('BTN_PAGE');
        ctx.hideButton('BTN_ACTION');
        settings.onChange(wanted);
        ui.onVisible((name, on) => {
            if (name !== 'MAIN') return;
            reader.setVisible(on);
            if (on) wanted();
        });
        reader.setVisible(ui.isVisible('MAIN'));
        wanted();
        reader.init().catch((e) => log.warn('DPF diagnostic link: ' + e));

        function snapshot() {
            const preview = demo(), now = Date.now(), records = preview ? DEMO.records : reader.records;
            const rec = (id) => records[id];
            const value = (id) => {
                const r = rec(id);
                const age = C.records[id].live ? 15000 : 65000;
                return r && (preview || (!r.error && D.fresh(r, now, age))) ? r.value : null;
            };
            const history = preview ? DEMO.history : reader.history;
            const measured = value('44BE'), simulated = !D.finite(measured) && D.finite(value('44BA'));
            const soot = simulated ? value('44BA') : measured;
            const tc = D.finite(value('4502')) ? value('4502') : value('44EF');
            const slope = preview ? DEMO.estimate.rate : D.finite(measured) ? D.trend(history, 5) : null;
            const flags = !preview && reader.variantName === 'D83BX7C0' ? D.regenFlags(rec('44BB'), rec('467E'), now) : null;
            const state = flags || D.regenState(value('44BB'), tc, slope);
            // The kit changes its demo source on a timer; discard a lingering simulated frame.
            const raw = preview ? DEMO.vehicle : car.data();
            const vehicle = !preview && raw.demo ? {} : raw;
            if (wasDemo !== preview) {
                estimator = new D.RegenEstimator(target());
                wasDemo = preview;
            }
            let estimate;
            if (preview) {
                estimate = Object.assign({}, DEMO.estimate, { target: target(), soot: measured });
                const left = estimate.soot - estimate.target;
                estimate.progress = 1 - left / (estimate.startSoot - estimate.target);
                estimate.etaMinutes = left / -estimate.rate;
                estimate.distanceRemaining = estimate.etaMinutes / 60 * estimate.averageMovingSpeed;
            } else {
                estimator.setTarget(target());
                estimate = estimator.update({ t: now, active: state.active, soot: measured, speed: vehicle.speed });
                if (!D.finite(measured) || !state.active) estimate = {};
            }
            const next = D.nextRegenEstimate({ active: state.active, averageIntervalKm: value('44C7'),
                distanceSinceKm: value('44BF'), operatingSeconds: value('44B7'), successfulRegens: value('44B8'),
                currentSpeed: vehicle.speed });
            const fahrenheit = settings.get('tempUnit') === 'F';
            const theme = settings.get('theme');
            return { now, preview, records, value, history, soot, simulated, tc, slope, state, direct: !!flags,
                estimate, next, vehicle, target: target(), unit: fahrenheit ? '°F' : '°C',
                temp: (c) => D.finite(c) && fahrenheit ? c * 9 / 5 + 32 : c,
                status: preview ? 'DEMO' : reader.status(),
                variant: preview ? DEMO.variantName : reader.variantName,
                index: preview ? DEMO.sgbd : reader.sgbd,
                error: preview ? '' : reader.lastError,
                unsupported: !preview && reader.checked && !reader.supported,
                accent: theme && theme !== 'm_tricolour' ? ctx.theme().accent : '#ff732c' };
        }

        ctx.loop('MAIN', 5, () => {
            const cv = ctx.canvas(1600, 520).clear('#07080a');
            Sport.draw(cv, ctx.theme(), page, snapshot(), open);
            return ui.image('MAIN_GFX', cv);
        });
    },
});

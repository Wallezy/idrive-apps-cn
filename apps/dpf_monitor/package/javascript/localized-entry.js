require('./app.js');
// 汉化：抖音 小白科技杂物社 · BiliBili 小白151 · GitHub JackieZ123430
// https://github.com/JackieZ123430/alexp50-bmw-apps-cn
'use strict';

const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const { createSession } = require('./dpf-session');
const Sport = require('./sport');

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['speed', 'temps']);
        const session = createSession(ctx, car);
        const { reader, demo, wanted, open, snapshot } = session;
        ui.onClick('BTN_PAGE', () => open((session.page() + 1) % Sport.count));
        ui.onClick('BTN_ACTION', () => { if (!demo()) reader.refresh(); });
        ctx.onTab((i, closedSheet) => { if (i !== session.page() || !closedSheet) open(i); });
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

        ctx.loop('MAIN', 5, () => {
            const cv = ctx.canvas(1600, 520).clear('#07080a');
            Sport.draw(cv, ctx.theme(), session.page(), snapshot(), open);
            return ui.image('MAIN_GFX', cv);
        });
    },
});

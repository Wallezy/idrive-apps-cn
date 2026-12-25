'use strict';

const path = require('path');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { setImage } = require('./kit/record');
const { finite } = require('./dpf');
const { records } = require('./catalog');

const TABS = ['Overview', 'Regeneration', 'History', 'Filter health', 'Details', 'Soot trend', 'Diagnostic link'];
const WHITE = '#f6f7fa', DIM = '#b6beca', LINE = '#444950', TRACK = '#282d34';
const imageIds = { park: 1, road: 2 };
const pictures = require('./kit/pack').open(path.join(__dirname, 'g12'));
const loaded = new Set();

function car(cv, name, x, y) {
    const img = pictures.json(name + '.json'), id = imageIds[name];
    if (!img.rgba) return;
    if (!loaded.has(id)) {
        setImage(id, img.w, img.h, Buffer.from(img.rgba, 'base64'), true);
        loaded.add(id);
    }
    // Preserve the transparent edges on both the software and GPU renderers.
    cv.image(id, Math.round(x - img.w / 2), y, img.w, img.h);
}

// The light numeric font has a hyphen but no em dash glyph.
const fmt = (v, d = 0) => finite(v) ? v.toFixed(d) : '--';
const km = (v) => fmt(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function time(minutes) {
    if (!finite(minutes)) return '—';
    const m = Math.max(0, Math.round(minutes));
    return (m >= 60 ? Math.floor(m / 60) + ' h ' : '') + (m % 60) + ' min';
}
function text(cv, str, x, y, size, color = WHITE, align = 'left', max = 1600, font = 'label') {
    const opts = { align, font };
    const w = cv.textWidth(str, size, opts);
    cv.text(str, x, y, w > max ? size * max / w : size, color, opts);
}

// Mixed type sizes on one baseline. The separator and units shrink with the
// figures, including on long intervals, Fahrenheit cars and unknown readings.
function quantity(cv, x, y, max, size, parts, align = 'center') {
    let width = 0;
    const runs = parts.map((p) => {
        const font = p === '|' || typeof p === 'number' ? 'light' : 'label';
        const s = p === '|' ? size : typeof p === 'number' ? size : size * 0.53;
        const str = typeof p === 'number' ? fmt(p) : p;
        const w = p === '|' ? size * 0.85 : cv.textWidth(str, s, { font, literal: true }) + size * 0.09;
        width += w;
        return { w, s, str, font };
    });
    const k = Math.min(1, max / width);
    let at = x - width * k * (align === 'right' ? 1 : 0.5);
    for (const r of runs) {
        if (r.str === '|') cv.fillRect(at + k * r.w / 2, y - k * size * 0.73, 1, k * size * 0.8, '#5e656f');
        else text(cv, r.str, at, y, r.s * k, r.font === 'light' ? WHITE : '#d4dae2', 'left', max, r.font);
        at += r.w * k;
    }
}
function distanceTime(cv, x, y, width, size, distance, minutes) {
    const m = finite(minutes) ? Math.max(0, Math.round(minutes)) : NaN;
    const parts = [finite(distance) ? distance : NaN, 'km', '|'];
    if (m >= 60) parts.push(Math.floor(m / 60), 'h');
    parts.push(m % 60, 'min');
    quantity(cv, x, y, width, size, parts);
}

function symbol(cv, kind, x, y, c = DIM) {
    const line = (...points) => cv.polyline(points.map(([a, b]) => [x + a, y + b]), 2.5, c);
    const arc = (a, b, r = 16) => cv.arc(x, y, r - 2.5, r, a, b, c, { round: true });
    const dot = (a, b, r = 2) => cv.circle(x + a, y + b, r, c);
    switch (kind) {
    case 'filter':
        cv.strokeRoundRect(x - 11, y - 10, 22, 20, 2, 2.5, c);
        for (const i of [-1, 1]) for (const j of [-1, 1]) line([11*i, 9*j], [15*i, 4*j], [20*i, 4*j]);
        for (const i of [-6, 0, 6]) for (const j of [-5, 0, 5]) dot(i, j, 1.3);
        break;
    case 'temp': case 'water':
        cv.strokeRoundRect(x - 4, y - 17, 8, 24, 4, 2.4, c);
        for (const j of [-12, -6, 0]) line([8, j], [13, j]);
        if (kind === 'water') {
            for (const j of [8, 14]) line([-16,j], [-11,j-3], [-5,j], [0,j-3], [6,j], [11,j-3], [16,j]);
        } else {
            cv.arc(x, y + 10, 6, 8.5, 34, 326, c);
            dot(0, 10, 3); line([0, 9], [0, -6]);
        }
        break;
    case 'meter':
        arc(-125, 125); line([-12,9], [12,9]); dot(0,2,3.2); line([0,2], [6,-7]);
        for (const i of [-1,1]) line([i*9,-4],[i*10,-6]);
        line([0,-8],[0,-11]); break;
    case 'regen':
        arc(-67, 69); arc(113, 249);
        line([-15,-12],[-14,-5],[-7,-6]); line([15,12],[14,5],[7,6]);
        for (const i of [-3,3]) line([i,-5],[i+1,0],[i-1,4],[i,6]);
        break;
    case 'history': case 'clock':
        arc(kind === 'clock' ? 0 : -48, kind === 'clock' ? 360 : 254);
        if (kind === 'history') line([-15,-13],[-15,-4],[-6,-4]);
        line([0,-9],[0,0],[7,5]); break;
    case 'shield':
        line([0,-17],[-14,-12],[-13,3],[-9,10],[0,17],[9,10],[13,3],[14,-12],[0,-17]);
        line([-7,0],[-2,5],[7,-5]); break;
    case 'graph':
        line([-15,-14],[-15,13],[15,13]); line([-11,4],[-5,-3],[0,2],[14,-12]); break;
    case 'road':
        line([-14,13],[-7,-13]); line([14,13],[7,-13]);
        for (const j of [-12,-2,8]) line([0,j],[0,j+4]);
        break;
    case 'info':
        arc(0,360); dot(0,-7,2.4); line([-2,-1],[0,-1],[0,8]); line([-2,8],[3,8]); break;
    }
}

function backdrop(cv, x, w, hot) {
    cv.gradientRect(x, 0, w, 520, [[0, '#07080a'], [0.48, hot ? '#251c18' : '#171d23'], [1, '#07080a']]);
    // A restrained field of pinpoints, fading into the title and lower sill.
    for (let y = 59; y < 451; y += 31) {
        const col = [154, 174, 193, Math.max(5, 78 - Math.abs(y - 242) * 0.4)];
        for (let i = x + 17; i < x + w; i += 31) cv.fillRect(i, y, 1.6, 1.6, col);
    }
}
function dial(cv, x, y, value, unit, label, max, decimals, icon, accent) {
    const progress = icon === 'regen', r = progress ? 179 : 194;
    const angle = finite(value) ? -135 + 270 * Math.max(0, Math.min(1, value / max)) : -135;
    const point = (degrees, radius) => {
        const a = degrees * Math.PI / 180;
        return [x + Math.sin(a) * radius, y - Math.cos(a) * radius];
    };
    cv.arc(x, y, r + 4, r + 7, -135, 135, '#4b535d');
    cv.arc(x, y, r - 17, r, -135, 135, TRACK);
    if (angle > -135) {
        cv.arc(x, y, r - 26, r + 8, -135, angle, withAlpha(accent, 0.08));
        cv.arc(x, y, r - 21, r + 3, -135, angle, withAlpha(accent, 0.22));
        cv.arc(x, y, r - 17, r, -135, angle, accent);
        cv.arc(x, y, r - 2, r, -135, angle, '#ffdcc8');
    }
    for (let i = 0; i <= 40; i++) {
        const a = -135 + 6.75 * i, major = i % 5 === 0;
        cv.line(...point(a, r + 7), ...point(a, r + (major ? 22 : 14)), major ? 2.7 : 1.6,
            a <= angle || major ? '#e5e9ec' : '#89919c');
        if (!progress && i % 10 === 0) {
            const [px, py] = point(a, r - (max > 999 ? 51 : 45));
            text(cv, fmt(max * i / 40), px, py + 8, 24, '#dde3eb', 'center');
        }
    }
    if (finite(value)) cv.line(...point(angle, r - 24), ...point(angle, r + 24), 4.5, '#fff7ed');
    text(cv, label, x, y - (progress ? 36 : 28), 30, '#d7dde4', 'center', 251);
    const shown = fmt(value, decimals);
    const font = 'light', size = progress ? 104 : 90;
    const sw = cv.textWidth(shown, size, { font, literal: true });
    const uw = cv.textWidth(unit, size * 0.5, { literal: true }), width = sw + uw + 9;
    const factor = Math.min(1, (progress ? 260 : 239) / width), at = x - factor * width / 2;
    const base = y + (progress ? 63 : 59);
    text(cv, shown, at, base, size * factor, WHITE, 'left', 252, font);
    text(cv, unit, at + (sw + 9) * factor, base, size * 0.5 * factor, '#d8dfe7');
    symbol(cv, icon, x, y + r - 28, progress ? accent : '#c9d0d8');
}

function regenLabel(m) {
    if (m.state.active) return m.direct ? 'Regeneration active' : 'Regeneration inferred';
    if (m.state.requested) return 'Regeneration requested';
    if (m.direct) return 'Regeneration inactive';
    if (!finite(m.soot) || !finite(m.tc)) return 'Waiting for engine data';
    return m.state.text === 'FILTER HOT' ? 'Filter hot' : 'No regeneration detected';
}

function overview(cv, m, open) {
    const { state, estimate, unit, temp, accent } = m;
    const active = state.active, requested = !active && state.requested;
    const title = active ? 'Remaining this cycle' : requested ? 'Regeneration requested' : 'Since last regeneration';
    const distance = m.value('44BF'), seconds = m.value('44B7');
    const subtitle = active && !finite(estimate.etaMinutes) ? 'Learning soot burn rate'
        : requested ? 'Waiting for the engine to start regeneration'
        : active ? 'Estimated distance and driving time'
        : !finite(distance) && !finite(seconds) ? 'Waiting for engine data'
        : 'Distance and engine running time';
    backdrop(cv, 0, 1600, active);
    const sootScale = finite(m.soot) ? Math.max(60, Math.ceil(m.soot / 20) * 20) : 60;
    dial(cv, 250, 220, m.soot, 'g', m.simulated ? 'Simulated soot' : 'Soot mass', sootScale, 1, 'filter', accent);
    dial(cv, 1350, 220, temp(m.tc), unit, 'Exhaust temp.', unit === '°F' ? 1600 : 800, 0, 'temp', accent);
    text(cv, title, 800, 41, 36, WHITE, 'center', 618);
    if (requested) {
        symbol(cv, 'regen', 800, 92, accent);
    } else {
        const d = active ? estimate.distanceRemaining : distance;
        const t = active ? estimate.etaMinutes : finite(seconds) ? seconds / 60 : null;
        distanceTime(cv, 800, 119, 589, 76, d, t);
    }
    text(cv, subtitle, 800, 159, 26, DIM, 'center', 600);
    car(cv, 'park', 800, 204);
    if (active && finite(estimate.progress)) {
        cv.fillRect(566, 416, 404, 6, TRACK);
        cv.fillRect(566, 416, 404 * estimate.progress, 6, accent);
        text(cv, fmt(estimate.progress * 100) + '%', 1037, 427, 24, WHITE, 'right');
    }
    cv.target(12, 4, 478, 428, () => open(5), 'soot-trend', 144);
    cv.target(496, 4, 608, 428, () => open(1), 'forecast', 5);
    cv.target(1110, 4, 478, 428, () => open(4), 'sensors', 144);
    cv.gradientRect(0, 437, 1600, 83, [[0, '#1d2125'], [1, '#0c0e10']]);
    cv.fillRect(0, 437, 1600, 1, '#5d636a');
    const items = [
        ['meter', (m.corrected ? 'DPF pressure diff.  ' : 'Raw pressure diff.  ') + fmt(m.pressure, 1) + ' hPa', 3],
        ['regen', regenLabel(m), 1],
        ['water', 'Coolant  ' + fmt(temp(m.vehicle.coolant)) + ' ' + unit, 4],
    ];
    items.forEach(([icon, label, dest], i) => {
        const x = 1600 / 3 * i;
        if (i) cv.fillRect(x, 455, 1, 47, '#505760');
        const w = Math.min(436, cv.textWidth(label, 31));
        const a = x + (1600 / 3 - w - 48) / 2;
        const belowZero = i === 0 && m.pressure < 0;
        symbol(cv, icon, a + 15, 479, belowZero ? '#ffb248' : i === 1 ? accent : DIM);
        text(cv, label, a + 48, 490, 31, belowZero ? '#ffb248' : WHITE, 'left', 436);
        cv.target(x, 437, 1600 / 3, 83, () => open(dest), 'footer-' + i, 0);
    });
}

function menu(cv, m, page, open) {
    const w = 338, h = 87, { accent } = m;
    cv.gradientRect(0, 0, w, 520, [[0, '#1b1e22'], [1, '#0c0e10']]);
    cv.fillRect(w - 1, 0, 1, 520, '#61676d');
    ['filter', 'regen', 'history', 'shield', 'info'].forEach((icon, i) => {
        const y = i * h, selected = page === i || (page === 6 && i === 4);
        if (selected) {
            cv.rampRect(0, y, w, h, 0, ['#2d1b16', '#49231b', '#54251a'], 0, w);
            cv.fillRect(0, y, w, 1, accent);
            cv.fillRect(0, y + h - 2, w, 2, accent);
            cv.quad([[w-9,y+10],[w,y],[w,y+h],[w-9,y+h-10]], accent);
        } else cv.fillRect(9, y + h - 1, w - 20, 1, LINE);
        symbol(cv, icon, 48, y + 44, selected ? accent : DIM);
        text(cv, TABS[i], 86, y + 54, 34, selected ? WHITE : '#dde2e8', 'left', 230);
        cv.target(0, y, w, h, () => open(i), 'menu-' + i, 0);
    });
    cv.fillRect(w/2, 447, 1, 63, LINE);
    symbol(cv, 'graph', 84, 478, page === 5 ? accent : DIM);
    symbol(cv, 'meter', 253, 478);
    cv.target(0, 435, w/2, 85, () => open(5), 'graph', 0);
    cv.target(w/2, 435, w/2, 85, () => open(0), 'sport', 0);
}
function heading(cv, x, label, subtitle, align = 'left', w = 548) {
    text(cv, label, x, 55, 37, WHITE, align, w);
    text(cv, subtitle, x, 94, 26, DIM, align, w);
}
function row(cv, x, y, w, label, val, unit, icon) {
    cv.fillRect(x, y, w, 1, LINE);
    if (icon) symbol(cv, icon, x+18, y+47);
    const reading = val + (unit ? ' ' + unit : '');
    const room = Math.min(w * 0.53, cv.textWidth(reading, 42, { literal: true }));
    text(cv, label, x + (icon ? 50 : 0), y+57, 30, WHITE, 'left', w - room - (icon ? 66 : 16));
    text(cv, reading, x + w, y+61, 42, WHITE, 'right', room);
}
function button(cv, x, y, w, label, color, run, key, h = 73) {
    cv.gradientRect(x, y, w, h, [[0,'#2c3035'],[1,'#16191c']]);
    cv.fillRect(x, y, w, 1, '#656a70');
    text(cv, label, x+19, y+h/2+10, 30, color, 'left', w-66);
    cv.polyline([[x+w-34,y+h/2-9],[x+w-25,y+h/2],[x+w-34,y+h/2+9]], 2.4, color);
    cv.target(x, y, w, h, run, key, 0);
}
function split(cv, x) {
    cv.fillRect(x, 0, 1, 520, '#62686f');
}

function regeneration(cv, m, open) {
    const { state, direct, estimate, next, value, accent } = m, x = 668;
    backdrop(cv, 338, 658, state.active);
    split(cv, 996);
    if (state.active) {
        heading(cv, x, 'Regeneration in progress', direct ? 'Confirmed by the engine computer'
            : 'Inferred from heat and falling soot mass', 'center', 600);
        const percent = finite(estimate.progress) ? 100 * estimate.progress : null;
        dial(cv, x, 316, percent, '%', 'Estimated progress', 100, 0, 'regen', accent);
        heading(cv, 1028, 'Remaining this cycle', finite(estimate.etaMinutes) ?
            'Estimated distance and driving time' : 'Learning soot burn rate');
        distanceTime(cv, 1298, 181, 532, 76, estimate.distanceRemaining, estimate.etaMinutes);
        row(cv, 1028, 218, 538, m.simulated ? 'Simulated soot' : 'Soot mass', fmt(m.soot, 1), 'g', 'filter');
        row(cv, 1028, 318, 538, 'Exhaust temp.', fmt(m.temp(m.tc)), m.unit, 'temp');
        row(cv, 1028, 418, 538, 'Soot change', fmt(estimate.rate, 2), 'g/min', 'graph');
        cv.target(342, 110, 648, 404, () => open(5), 'progress-trend', 6);
        cv.target(1028, 418, 538, 100, () => open(5), 'rate-trend', 1);
    } else {
        const reached = next.status === 'AVERAGE REACHED';
        heading(cv, x, state.requested ? 'Regeneration requested' : reached ? 'Average interval reached' : 'To average interval',
            state.requested ? 'Waiting for regeneration to start' : !reached && !next.ready ? 'Waiting for engine data'
                : 'Historical comparison only · start time unknown', 'center', 600);
        if (state.requested || reached) symbol(cv, 'regen', x, 154, accent);
        else distanceTime(cv, x, 192, 575, 85, next.remainingDistance, next.etaMinutes);
        car(cv, 'road', x, 232);
        if (next.ready) text(cv, finite(next.etaMinutes) ? 'Time based on average speed this cycle'
            : 'Waiting for a reliable average speed', x, 493, 24, DIM, 'center', 600);
        heading(cv, 1028, 'Regeneration interval', 'Distance compared with past cycles');
        text(cv, fmt(value('44BF')) + ' km covered', 1028, 163, 30);
        text(cv, finite(next.progress) ? fmt(next.progress * 100) + '%' : '—', 1566, 164, 40, WHITE, 'right', 160);
        cv.fillRect(1028, 184, 538, 11, '#393f46');
        if (next.progress > 0) {
            const w = Math.min(1, next.progress) * 538;
            cv.rampRect(1028,184,w,11,0,['#a74115',accent],1028,w);
            cv.fillRect(1028 + w - 3,184,3,11,'#ffded0');
        }
        row(cv,1028,225,538,'Average interval',fmt(value('44C7')),'km');
        row(cv,1028,323,538,'Average speed',fmt(next.averageSpeed,1),'km/h');
        if (finite(m.meanStart)) row(cv,1028,421,538,'Avg. soot at start',fmt(m.meanStart,1),'g');
        else row(cv,1028,421,538,'Completed cycles',fmt(value('44B8')));
        cv.target(1028, 225, 538, 295, () => open(2), 'interval-history', 1);
    }
}

function history(cv, m, open) {
    const { value, accent } = m, seconds = value('44B7'), distance = value('44BF');
    const average = seconds >= 600 && finite(distance) ? distance / (seconds / 3600) : null;
    split(cv, 970);
    heading(cv, 373, 'Since last regeneration', 'Last completed at ' + km(value('44D1')) + ' km');
    row(cv,373,115,560,'Distance driven',fmt(distance,1),'km','road');
    row(cv,373,211,560,'Engine running time',time(finite(seconds) ? seconds / 60 : null),'','clock');
    row(cv,373,307,560,'Fuel used',fmt(value('44BC'),2),'L','filter');
    button(cv,373,420,560,m.state.active ? 'See current cycle' : 'Compare intervals',accent,() => open(1),'estimate');
    heading(cv, 1006, 'Regeneration history', 'Stored by the engine computer');
    row(cv,1006,115,560,'Completed cycles',fmt(value('44B8')),'','history');
    row(cv,1006,211,560,'Average interval',fmt(value('44C7')),'km','regen');
    row(cv,1006,307,560,'Average speed',fmt(average,1),'km/h','meter');
    button(cv,1006,420,560,'View soot trend',accent,() => open(5),'history-trend');
}

function health(cv, m, open) {
    backdrop(cv,338,658,false);
    split(cv,996);
    heading(cv,668,'Filter service','Remaining distance estimated by BMW','center',608);
    text(cv,km(m.value('4C78')) + ' km',668,193,85,WHITE,'center',582,'light');
    car(cv,'park',668,255);
    heading(cv,1030,'Filter readings',m.pressure < 0 ? 'Pressure below zero · check sensor readings'
        : m.corrected ? 'Engine-corrected differential pressure' : 'Diesel particulate filter');
    row(cv,1030,115,536,'Oil ash mass',fmt(m.value('44BD'),1),'g','filter');
    row(cv,1030,211,536,'Corrected soot',fmt(m.value('44B9'),2),'g','graph');
    row(cv,1030,307,536,m.corrected ? 'Corrected pressure' : 'Raw pressure',fmt(m.pressure,1),'hPa','meter');
    button(cv,1030,420,536,'View sensor data',m.accent,() => open(4),'filter-data');
}

function age(r, now) {
    if (!r || !r.at) return r && r.error ? 'No data' : 'Waiting';
    const s = Math.max(0, Math.round((now - r.at) / 1000));
    const a = s < 60 ? s + ' s' : s < 3600 ? Math.floor(s / 60) + ' min' : Math.floor(s / 3600) + ' h';
    return (r.cached ? 'Saved · ' : r.error ? 'Last · ' : '') + a;
}

function details(cv, m, open, link) {
    heading(cv,373, link ? 'Diagnostic link' : 'Sensor readings',
        'DDE · ' + m.variant + '     SGBD · ' + (m.index || '—') + '     ' + m.status, 'left', 705);
    button(cv,1128,20,438,link ? 'View sensor readings' : 'Diagnostic link and codes',m.accent,
        () => open(link ? 4 : 6),'more-data');
    const rows = link ? ['44BB','467E','44C0','44C2','44BF','44C7']
        : ['44BE','44BA','44B9','4502','44EF','44ED','car'];
    if (!m.preview && m.variant === 'D83BX7C0' && !link) rows.splice(6, 0, '44F8');
    const line = (y, label, id, reading, when, header) => {
        text(cv,label,373,y,header ? 24 : 28,header ? DIM : WHITE,'left',585);
        text(cv,id,990,y,26,DIM);
        text(cv,reading,1358,y,header ? 24 : 30,header ? DIM : WHITE,'right',245);
        text(cv,when,1564,y,25,DIM,'right',174);
    };
    line(140,'Measurement','Source','Reading','Age',true);
    rows.forEach((id, i) => {
        const y = 154 + (rows.length === 8 ? 45 : 51) * i;
        cv.fillRect(373,y,1191,1,LINE);
        if (id === 'car') {
            line(y+34,'Coolant temperature','Vehicle',fmt(m.temp(m.vehicle.coolant)) + ' ' + m.unit,'—');
            return;
        }
        const field = records[id].field, r = m.records[id], value = r && r.ok ? r.value : null;
        const temperature = field.u === '°C', unit = temperature ? m.unit : field.u;
        const digits = unit === 'g' ? 2 : unit === 'hPa' || id === '44BF' ? 1 : 0;
        const label = { '44BE':'Soot mass', '44B9':'Corrected soot', '4502':'Temperature before filter',
            '44EF':'Corrected temperature before filter', '44ED':'Raw differential pressure',
            '44F8':'Corrected differential pressure' }[id] || records[id].label;
        line(y+34,label,id,fmt(temperature ? m.temp(value) : value,digits) + (unit ? ' ' + unit : ''),
            records[id].variant && records[id].variant !== m.variant ? 'N/A' : m.preview ? 'Demo' : age(r,m.now));
    });
    if (link) {
        text(cv,'Read only · DDE address 0x12 · UDS 0x22',373,498,23,DIM);
        text(cv,'Last error: ' + (m.error || 'none'),1564,498,23,m.error ? '#ffb248' : DIM,'right',685);
    }
}

function trend(cv, m, open) {
    const end = m.preview && m.history.length ? m.history[m.history.length-1].t : m.now;
    const points = m.history.filter((p) => p.t <= end && p.t >= end - 1200000 && finite(p.soot));
    const vals = points.map((p) => p.soot);
    const lo = vals.length ? Math.floor(Math.min(...vals)) : 0;
    const step = vals.length ? Math.max(0.25, Math.ceil(Math.max(...vals) - lo) / 4) : 1;
    const elapsed = finite(m.estimate.elapsedMinutes) ? ' · ' + time(m.estimate.elapsedMinutes)
        + ' · ' + fmt(m.estimate.distance, 1) + ' km driven' : '';
    heading(cv,373,'Soot mass (g) · Last 20 minutes',regenLabel(m) + elapsed,'left',760);
    text(cv,fmt(m.value('44BE'),1) + ' g',1564,87,72,WHITE,'right',356,'light');
    for (let i=0; i<=4; i++) {
        const y = 376-i*59;
        cv.fillRect(455,y,1084,1,LINE);
        text(cv,String(lo+i*step),437,y+8,22,DIM,'right',84);
        text(cv,['-20 min','-15','-10','-5','Now'][i],455+i*271,417,24,DIM,i === 0 ? 'left' : i === 4 ? 'right' : 'center');
    }
    if (points.length) {
        let group = [];
        const plot = () => {
            if (group.length > 1) {
                cv.fillUnder(group,376,withAlpha(m.accent,0.18));
                cv.polyline(group,4,m.accent);
            }
            const p = group[group.length-1];
            cv.circle(p[0],p[1],7,WHITE);
            cv.circle(p[0],p[1],5,m.accent);
        };
        points.forEach((p, i) => {
            // Do not connect samples across missing data or a closed app.
            if (i && p.t - points[i-1].t > 30000) { plot(); group = []; }
            group.push([1539 - 1084 * (end-p.t)/1200000, 376 - 59 * (p.soot-lo)/step]);
        });
        plot();
    } else text(cv,'Waiting for measured soot history',998,264,31,DIM,'center');
    text(cv,'Start  ' + fmt(m.estimate.startSoot,1) + ' g',390,484,28);
    text(cv,'Target  ' + fmt(m.target,1) + ' g',645,484,28);
    text(cv,'Change  ' + fmt(m.slope,2) + ' g/min',890,484,28,WHITE,'left',335);
    button(cv,1288,442,279,'Regeneration',m.accent,() => open(1),'back-cycle',63);
}

function draw(cv, t, page, m, open) {
    const activePage = m.unsupported ? 0 : page;
    const side = cv.own && activePage !== 0;
    const badges = m.status === 'LIVE' ? [] : [{text:m.status,color:m.preview ? '#69baff' : '#ffc16a'}];
    cv.gradientRect(0,0,1600,520,[[0,'#131619'],[1,'#08090b']]);
    if (m.unsupported) {
        text(cv,'This engine is outside the verified DPF catalog',800,245,40,t.warn,'center');
        text(cv,'SGBD index ' + m.index + ' · See DDE variant in Settings',800,307,29,DIM,'center');
    } else {
        if (page) menu(cv,m,page,open);
        [overview,regeneration,history,health,details,trend,(c,s,f) => details(c,s,f,true)][page](cv,m,open);
    }
    // The full-screen renderer owns the physical header and the Settings tab.
    // The native fallback still cycles every page via BTN_PAGE.
    if (cv.chrome) G.frame(cv,t,side ? [] : TABS.slice(0,5),side ? -1 : activePage,badges);
    else if (badges.length) text(cv,m.status,1583,25,20,badges[0].color,'right');
}

module.exports = { draw, count: TABS.length };

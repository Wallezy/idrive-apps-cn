'use strict';
/*
 * Turn View: the front camera asked of the camera ECU while the cluster widget shows it and no other app asks
 * (spec docs/superpowers/specs/2026-11-06-turn-view-design.md 4.3). The camera functions of Drive Recorder's
 * recorder.js (connect, named, camCall, attach, camRequest, camCheck, camRelease) with the same behaviour:
 *
 * mgu-camcluster writes the camera the widget shows ("front") to /dev/shm/camcluster/showing every 5 s while it
 * decodes; read here every 2 s, fresh = written less than 15 s ago and "front". A period starts when it turns fresh:
 * state 'waiting', 5 s later the ECU's state is read (XView3D CurrentState, else ICAM2Proxy currentState). DR_ACTIVE
 * with perspective 1 -> 'on' (asked by us when attached, else by another app: Drive Recorder in its DR mode asks
 * itself), read again every 5 s while fresh. Not applied -> attached as icam2proxy's indirect client (once) and
 * DR_ACTIVE / MODE_MOSAIK / 1 asked, read back 5 s later ('asked'), at most 3 tries a period. Both states are read
 * (1.1.1: either one showing the front view counts). Not given 3 times, the ECU ready: the FALLBACK views asked once
 * each - 5 (front + rear: camcluster draws the front from its frames tagged 5: 'on'), 2 (the rear camera alone) is the
 * only proof of a car without a front camera: the ECU gives it when we ask it (and did not before) -> 'rearonly' (user
 * 2026-11-12: the widget then says "No front camera" and nothing else), the camera given back at once. Anything else ->
 * 'refused' with the ECU's state in the text (the ECU still starting, no camera service, no view given). 1.1.0 said
 * 'nofront' when the front view did not come or the service was missing: wrong on a BMW XM with cameras (2026-11-12).
 * No more asks until the file goes and comes again (still read: another app may get it on). Not fresh for 15 s (or the
 * file missing): the period ends, attached -> clientDetach ('released', then 'idle'). release() (app shutdown):
 * clientDetach when attached, and (1.7.3) no check or ask after it.
 * 1.7.3: never asked over anyone, on either path, checked before every ask: a parking view (refused, asked again when
 * it is gone), a crash recording or another app's DR_ACTIVE view (a perspective none of our asks this period made).
 * The front view = what camcluster draws (FRONT: its camera.cpp kAlone, 1 and 5; 7 / 9 / 10 no longer count and 7 is no
 * longer asked), in DR_ACTIVE or DR_STANDBY (tool 0.11.1); another app's 5 is taken as it is. And the XView3D path (an
 * X6 on iDrive 7, 2026-12-05: icam2proxy took none of our asks, CurrentState OFF; BimmerVision gets the camera there
 * through the camera ECU's own service, de.bmw.dass.XView3D 0x3003 changePerspective 20): when the ICAM2Proxy path ends
 * without a front view and XView3D's CurrentState is OFF (nobody has the cameras), changePerspective XV_TRY in turn
 * (DR_ACTIVE / MODE_MOSAIK / 1, DR_STANDBY / 1, DR_ACTIVE / 5, DR_STANDBY / 5), each asked again every second while
 * CurrentState stays OFF, XV_ASKS times, then the next; CurrentState read every second on this path; anything but OFF
 * is left alone (asked again when OFF again). 'on via XView3D' (and remembered in memoFile) only when CurrentState is
 * the candidate we asked: later periods start there (the ICAM2Proxy path again only when it gives nothing); ICAM2Proxy
 * giving it on our ask -> the default order. At the period's end / release() (after an ask still under way): XView3D
 * put back to the state before our first ask (OFF) when CurrentState is still exactly what we asked (6 after our 5: the
 * pair's rear) and nothing else was seen since it applied, or when it is OFF and our ask was never seen applied (it may
 * still land); anything else is left as it is. Fail closed: no ask (either path) unless a camera state was read in that
 * check. A memo file there but unreadable (not missing, not bad JSON): left as it is, never written. One release at a
 * time: it waits for an ICAM2Proxy ask under way, and a period starting meanwhile waits for it (its checks); the put-back
 * is the ending period's own (epoch), its state read again once if the read fails (then put back only when ours was
 * seen applied and is the last state read), and never once another state was seen after ours applied (the whole period).
 *
 *   const cam = create({ someipBuilders, log, memoFile?, showingFile?, now?, setTimer? });   (the last three for tests)
 *   cam.start(); cam.release() -> promise; cam.status() -> { state, text, tries, attached }; 'change'
 *   state: idle | waiting | asked | on | refused | rearonly | released
 */
const fs = require('fs');
const EventEmitter = require('events');

const SHOWING = '/dev/shm/camcluster/showing';
const READ_MS = 2000, FRESH_MS = 15000, CHECK_MS = 5000, TRIES = 3, RETRY_MS = 30e3;
const VIEW = 1;                         // the front camera alone (recorder.js VIEWS: req 1 -> shown 1)
const FALLBACK = [5, 2], REAR = 2;      // recorder.js VIEWS: 5 front + rear -> shown 5/6, 2 rear -> 2
// the perspectives camcluster draws the front camera from (camera.cpp kAlone: 1 alone, 5 the front of the 5/6 pair;
// 7/8 left / right and 9/10 two cameras side by side never)
const FRONT = [1, 5];
const XV_MS = 1000, XV_ASKS = 5;        // the XView3D path: CurrentState read every second, asks a candidate (while OFF)
const XV_TRY = [['DR_ACTIVE', 1], ['DR_STANDBY', 1], ['DR_ACTIVE', 5], ['DR_STANDBY', 5]];
const IF = {
    cam: ['de.bmw.infotainment.video.cameraproxy.CameraProxy', '1'],
    icam: ['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy', '1'],
    xv: ['de.bmw.dass.XView3D', '1'],
};
const CAM_WIRE = { CLIENT_INDIRECT: 1, DR_ACTIVE: 51, MODE_MOSAIK: 50 };
// XView3DState's enums (G20 catalogue, DASSTypes): the wire numbers when the proxy refuses names
const XV_APP = { OFF: 0, TOPREARVIEW: 1, SIDEVIEW: 2, RFK: 3, OFFROAD: 20, DR_STANDBY: 50, DR_ACTIVE: 51, DR_CRASH: 52,
    REMOTE360: 60, SIGNAL_UNFILLED: 255 };
const XV_MODE = { AUTOMATIC_CAMERA: 0, FIXED_CAMERA: 1, FREE_CAMERA: 2, BIRDSEYE_VIEW: 3, TRAILER_ZOOM: 4, SIDEVIEW_FRONT: 5,
    SIDEVIEW_REAR: 6, MODE_RCP: 7, MODE_PMA: 8, CAR_WASH: 9, DOOR_PROTECTION: 10, RFK_REARVIEW: 11, RFK_SIDEVIEW: 12,
    RFK_TRAILER_ZOOM: 13, MODE_OFFROAD: 20, MODE_RFA: 30, MODE_IDL: 40, MODE_MOSAIK: 50, MODE_AHA: 60, SIGNAL_UNFILLED: 255 };

const errText = (e) => String(e && e.message || e).slice(0, 120);
const isState = (s) => !!s && typeof s === 'object';
const wire = (v, table) => (/^\d+$/.test(String(v)) ? Number(v) : table[v]);
// a CurrentState's view in DR mode, DR_ACTIVE or DR_STANDBY (else null); one that shows the front view alone applied
const drView = (s) => (isState(s) && /^(DR_ACTIVE|DR_STANDBY|51|50)$/.test(String(s.application)) ? Number(s.perspective) : null);
const applied = (s) => drView(s) === VIEW;
const isOff = (s) => isState(s) && /^(OFF|0)$/.test(String(s.application));
const stateText = (s) => (isState(s) ? `${s.application}/${s.mode}/${s.perspective}` : 'no state');
// exactly the XView3DState a (application, mode, perspective; names or numbers alike); ours = that, or 6 after our 5
// (the rear of the 5/6 pair: CurrentState may name either)
const sameState = (a, s) => wire(a.application, XV_APP) === wire(s.application, XV_APP) && wire(a.mode, XV_MODE) === wire(s.mode, XV_MODE)
    && Number(a.perspective) === Number(s.perspective);
const ourState = (a, s) => sameState(a, s) || (Number(a.perspective) === 5 && sameState(Object.assign({}, a, { perspective: 6 }), s));
// the ECU still starting (Drive Recorder's notReady) / showing a parking view (Xview3DApplication TOPREARVIEW 1,
// SIDEVIEW 2, RFK 3, OFFROAD 20, REMOTE360 60): no verdict on the front camera then
const notReady = (s) => !isState(s) || /^(SIGNAL_UNFILLED|255)$/.test(String(s.application)) || Number(s.perspective) === 255;
const parking = (s) => /^(TOPREARVIEW|SIDEVIEW|RFK|OFFROAD|REMOTE360|1|2|3|20|60)$/.test(String(s.application));
// a state none of our ICAM2Proxy asks this period made: a crash recording, or a DR_ACTIVE view we did not ask (0 = the
// ECU's black filler for a view it lacks, 6 = the rear of the 5/6 pair: ours once we asked)
const foreign = (p, s) => /^(DR_CRASH|52)$/.test(String(s.application)) || (/^(DR_ACTIVE|51)$/.test(String(s.application))
    && !(p.views.indexOf(drView(s)) >= 0 || (drView(s) === 0 && p.views.length > 0) || (drView(s) === 6 && p.views.indexOf(5) >= 0)));

function create(o) {
    const log = o.log || (() => {}), someipBuilders = o.someipBuilders, file = o.showingFile || SHOWING, memoFile = o.memoFile || null;
    const now = o.now || Date.now, setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const api = new EventEmitter();
    const px = {}, link = {};
    let state = 'idle', text = 'not needed';
    let period = null, staleSince = null, gen = 0;     // period: { epoch, tries, ... } from the file turning fresh to 15 s stale
    let epoch = 0;                                      // the periods started (period.epoch: its number)
    let stopped = false;                                // release() (app shutdown) called
    // the ICAM2Proxy ask under way (attach + changeState); the release under way (a new period's checks wait for it)
    let camCookie = null, attaching = null, icamPending = null, releasing = null;
    // XView3D's last CurrentState; once we asked in a period { epoch, before, asked: { application, mode, perspective },
    // took, seen, foreign } (took: this ask seen applied, seen: one of ours this period, foreign: anything else seen after
    // that, kept for the period); the changePerspective call under way
    let lastXv = null, xvMine = null, xvPending = null;
    let memoKeep = false;                               // the memo file there but unreadable: left as it is, never written
    let memo = readMemo();                              // the path that gave the front view: { path: 'xv' | 'icam', ... }

    function set(s, t) {
        if (s === state && t === text) return;
        state = s; text = t;
        log(`camera request: ${s} (${t})`);
        api.emit('change', api.status());
    }

    // no file, bad JSON, not an object, an unknown path or candidate: nothing remembered; any other read error: nothing
    // remembered and the file kept (a good memo behind EACCES / EIO must not be overwritten)
    function readMemo() {
        let m;
        try { m = memoFile ? JSON.parse(fs.readFileSync(memoFile, 'utf8')) : null; } catch (e) {
            if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) { memoKeep = true; log('camera: the remembered path not read (the file left as it is):', errText(e)); }
            return null;
        }
        if (!isState(m)) return null;
        if (m.path === 'icam') return m;
        return m.path === 'xv' && XV_TRY.some((c) => c[0] === m.application && c[1] === m.perspective) ? m : null;
    }
    function remember(m) {
        if (!memoFile || memoKeep || JSON.stringify(m) === JSON.stringify(memo)) return;
        memo = m;
        try {
            fs.writeFileSync(memoFile, JSON.stringify(m));
            log(`camera: remembered the ${m.path === 'xv' ? `XView3D path (${m.application} / MODE_MOSAIK / ${m.perspective}, the ECU: ${m.state})` : 'ICAM2Proxy path'}`);
        } catch (e) { log('camera: the path not saved:', errText(e)); }
    }

    // (the timeout as a number: iDrive 7's oap-sdk 24.x takes nothing else, an object timed out at once - Drive Recorder 2.3.6)
    function connect(name) {
        link[name] = link[name] || 'connecting';
        Promise.resolve().then(() => someipBuilders.buildAndInitTypedProxy(IF[name][0], IF[name][1], 10000))
            .then((p) => { px[name] = p; link[name] = 'ok'; log(`${name} connected`); },
                (e) => {
                    if (link[name] === 'connecting') log(`${name} not there yet (again every ${RETRY_MS / 1000} s):`, errText(e));
                    link[name] = `ERR ${errText(e)}`;
                    setTimer(() => connect(name), RETRY_MS);
                });
    }
    // getters, not notifiers (Car Data: notifiers often never fire for an app)
    const get = (name, field) => (px[name] ? Promise.resolve().then(() => px[name][field].getValue()).catch(() => undefined) : Promise.resolve(undefined));

    // enum arguments by name (getters return names); if the proxy refuses, once more as wire numbers
    const named = (fn, byName, byNumber) => Promise.resolve().then(() => fn(byName))
        .catch((e) => { log('enum names refused, trying numbers:', errText(e)); return fn(byNumber); });

    // CameraProxy 0xF789 is never offered on its own on the car (Drive Recorder 1.0.12): ICAM2Proxy extends it, so
    // clientAttach / clientDetach live on ICAM2Proxy. The catalogue lists only ICAM2Proxy's own changeState, so without
    // a typed method the call goes through the SDK proxy's native callMethod.
    function camCall(method, args) {
        if (px.cam) return px.cam[method](args);
        if (!px.icam) return Promise.reject(new Error('ICAM2Proxy not connected'));
        if (typeof px.icam[method] === 'function') return px.icam[method](args);
        if (px.icam._someIpProxy) return px.icam._someIpProxy.callMethod(method, args, 10000);
        return Promise.reject(new Error(`ICAM2Proxy has no ${method}`));
    }

    const camRequest = (view) => {
        const st = (a, m) => ({ cookie: camCookie, desiredState: { application: a, mode: m, perspective: view } });
        return named((a) => px.icam.changeState(a), st('DR_ACTIVE', 'MODE_MOSAIK'), st(CAM_WIRE.DR_ACTIVE, CAM_WIRE.MODE_MOSAIK));
    };

    // XView3D.changePerspective (one input, { xView3DState }); without a typed method the SDK proxy's native callMethod
    function xvCall(st) {
        if (!px.xv) return Promise.reject(new Error('XView3D not connected'));
        const call = (a) => (typeof px.xv.changePerspective === 'function' ? px.xv.changePerspective(a)
            : px.xv._someIpProxy ? px.xv._someIpProxy.callMethod('changePerspective', a, 10000)
                : Promise.reject(new Error('XView3D has no changePerspective')));
        return named(call, { xView3DState: st },
            { xView3DState: { application: wire(st.application, XV_APP), mode: wire(st.mode, XV_MODE), perspective: Number(st.perspective) } });
    }

    // attached as icam2proxy's indirect client (one cookie: a second request waits for the attach under way)
    const attach = () => (camCookie !== null ? Promise.resolve(camCookie) : attaching || (attaching =
        named((a) => camCall('clientAttach', a), { type: 'CLIENT_INDIRECT' }, { type: CAM_WIRE.CLIENT_INDIRECT })
            .then((r) => { attaching = null; camCookie = r && typeof r === 'object' ? r.cookie : r; log(`camera: attached, cookie ${camCookie}`); return camCookie; },
                (e) => { attaching = null; throw e; })));

    function camRelease() {
        // an ask or an attach under way ends first (its cookie would stay in icam2proxy, its changeState land after the detach)
        return Promise.resolve(icamPending).then(() => attaching).catch(() => null).then(() => {
            if (camCookie === null) return null;
            const c = camCookie;
            return Promise.resolve().then(() => camCall('clientDetach', { cookie: c }))
                .then(() => { camCookie = null; log(`camera: released (cookie ${c})`); }, (e) => log('camera release failed:', errText(e)));
        });
    }

    // a CurrentState read while we have asked through XView3D: ours seen applied / anything but ours or OFF after one of
    // ours applied (foreign: kept for the period, a re-ask does not clear it)
    function xvSeen(s) {
        const m = xvMine;
        if (!m.asked) return;
        if (ourState(m.asked, s)) m.took = m.seen = true;
        else if (m.seen && !isOff(s)) m.foreign = true;
    }
    // XView3D put back to the state before our first ask (after the ask under way lands), period ep's only, see the header
    function xvRestore(ep) {
        return Promise.resolve(xvPending).then(() => {
            const m = xvMine;
            if (!m || m.epoch !== ep) return null;              // none, or a newer period's: never put back over it
            xvMine = null;
            if (!m.asked) return null;
            const read = () => get('xv', 'CurrentState');
            return read().then((s) => (isState(s) ? s : read())).then((s) => {
                const unread = !isState(s);
                if (unread) s = m.took ? lastXv : null;         // not read twice: only ours seen applied, as last read
                const ours = isState(s) && ourState(m.asked, s), landing = !unread && isOff(s) && !m.took;
                const was = `${stateText(s)}${unread ? ', not read: the last state read' : ''}`;
                if (m.foreign || (!ours && !landing)) {
                    log(`camera: XView3D left as it is (${was}, ${m.foreign ? 'another state seen after ours applied' : 'not ours'})`);
                    return null;
                }
                const b = isOff(m.before) ? m.before : { application: 'OFF', mode: 'MODE_MOSAIK', perspective: 0 };
                const back = { application: b.application, mode: b.mode, perspective: Number(b.perspective) };
                return xvCall(back).then(() => log(`camera: XView3D put back to ${stateText(back)} (was ${was}, ${ours ? 'ours' : 'our ask not seen applied'})`),
                    (e) => log('camera: XView3D put back failed:', errText(e)));
            });
        });
    }
    // period ep's put-back, then the detach; one release at a time (a new period's checks wait for it: check())
    function release(ep) {
        const r = Promise.resolve(releasing).then(() => xvRestore(ep)).then(camRelease);
        const done = r.catch(() => null).then(() => { if (releasing === done) releasing = null; });
        releasing = done;
        return r;
    }

    // the next read of the ECU's state, ms (CHECK_MS) from now (a newer one, or the period's end, cancels it)
    function schedule(ms) {
        const g = ++gen;
        setTimer(() => { if (g === gen) check(); }, ms || CHECK_MS);
    }

    function ask(view) {
        const p = period, what = view === VIEW ? `try ${++p.tries}` : `view ${view}`;
        p.asked = view;
        if (p.views.indexOf(view) < 0) p.views.push(view);
        set('asked', view === VIEW ? `asked ${p.tries} of ${TRIES}` : `front view not given, asking view ${view}`);
        const sent = attach()
            .then(() => {
                if (period !== p) return null;                  // the widget went meanwhile
                return camRequest(view).then(() => log(`camera: cookie ${camCookie}, requested DR_ACTIVE / MODE_MOSAIK / ${view} (${what})`));
            })
            .catch((e) => log(`camera request failed (${what}):`, errText(e)));
        icamPending = sent;                                     // (camRelease waits for it)
        return sent.then(() => {
            if (icamPending === sent) icamPending = null;
            if (period === p) schedule();
        });
    }

    // the XView3D path: the current candidate asked (only while CurrentState is OFF: xvCheck), XV_ASKS times, then the next
    function xvAsk(p) {
        const x = p.xv;
        if (x.asks >= XV_ASKS) { x.i++; x.asks = 0; }
        const c = XV_TRY[x.i], first = x.asks++ === 0, st = { application: c[0], mode: 'MODE_MOSAIK', perspective: c[1] };
        set('asked', `XView3D ${c[0]} / ${c[1]}`);
        // icam2proxy's indirect client as on the ICAM2Proxy path (whether the ECU needs it here is not known), once a period
        p.xvAttach = p.xvAttach || (px.icam ? attach().catch(() => null) : Promise.resolve());
        const sent = p.xvAttach.then(() => {
            if (period !== p) return null;
            // as it goes out: one record a period (never merged into an older period's), foreign / seen kept across re-asks
            if (!xvMine || xvMine.epoch !== p.epoch) xvMine = { epoch: p.epoch, before: lastXv, seen: false, foreign: false };
            Object.assign(xvMine, { asked: st, took: false });
            if (p.views.indexOf(c[1]) < 0) p.views.push(c[1]);  // (its 0 / 6 then ours for foreign())
            return xvCall(st).then(() => {
                if (first) log(`camera: XView3D changePerspective ${c[0]} / MODE_MOSAIK / ${c[1]} (again every second while OFF, ${XV_ASKS} at most)`);
            });
        }).catch((e) => log(`camera: XView3D changePerspective ${c[0]} / MODE_MOSAIK / ${c[1]} failed:`, errText(e)));
        xvPending = sent;
        return sent.then(() => {
            if (xvPending === sent) xvPending = null;
            if (period === p) schedule(XV_MS);
        });
    }

    function xvCheck(p, xs, ss) {
        const x = p.xv, busy = ss.find((s) => foreign(p, s));
        if (!px.xv) set('refused', 'camera service not there yet');
        else if (ss.some(parking)) set('refused', 'a parking view has the cameras');
        else if (busy) set('refused', `another app has the cameras (${stateText(busy)})`);
        else if (notReady(xs)) set('refused', 'the cameras are not ready');
        else if (!isOff(xs)) set('refused', `no front view, left as it is (${stateText(xs)})`);
        else if (x.asks < XV_ASKS || x.i + 1 < XV_TRY.length) return xvAsk(p);
        else if (p.sticky) {                                   // the remembered path gave nothing: the ICAM2Proxy path again
            log('camera: the remembered XView3D path gave no front view, the ICAM2Proxy path again');
            Object.assign(p, { sticky: false, xv: null, xvSpent: true, tries: 0, fb: 0, views: [] });
            return ask(VIEW);
        } else set('refused', `XView3D gave no front view (${stateText(xs)})`);
        schedule(XV_MS);
        return null;
    }

    function on(p, front, xs) {
        const a = xvMine && xvMine.asked;
        if (p.xv && a && isState(xs) && sameState(a, xs)) {     // XView3D's own state is the candidate we asked: it works
            p.xv.asks = 0;                                      // OFF again later: asked afresh
            set('on', 'front view on via XView3D');
            remember({ path: 'xv', application: a.application, perspective: a.perspective, state: stateText(xs) });
        } else {
            const ours = !p.xv && camCookie !== null && p.views.indexOf(drView(front)) >= 0;
            set('on', `front view on${applied(front) ? '' : ` (view ${drView(front)})`}${ours ? '' : ', by another app'}`);
            if (ours) remember({ path: 'icam' });
        }
        schedule(p.xv ? XV_MS : CHECK_MS);
        return null;
    }

    function check() {
        const p = period;
        if (!p) return null;
        if (staleSince !== null) { schedule(); return null; }   // fresh again within 15 s: on from there
        if (releasing) {                                        // the last period's release first (detach, put-back)
            const g = gen;
            return releasing.then(() => (period === p && gen === g ? check() : null));
        }
        return Promise.all([get('xv', 'CurrentState'), get('icam', 'currentState')]).then((both) => {
            if (period !== p) return null;
            const xs = both[0], ss = both.filter(isState), s = ss[0];
            if (isState(xs)) {
                if (p.xv && stateText(xs) !== stateText(lastXv)) log(`camera: XView3D CurrentState ${stateText(xs)}`);
                lastXv = xs;
                if (xvMine) xvSeen(xs);
            }
            const front = ss.find(applied) || ss.find((x) => FRONT.indexOf(drView(x)) >= 0);
            if (front) return on(p, front, xs);
            if (p.rearOnly) { set('rearonly', 'rear camera only'); schedule(); return null; }    // holds for the period (camera given back)
            if (!ss.length) {                                   // no state read (both reads failed): no verdict, no ask
                set('refused', !px.icam && !px.xv ? (/^ERR/.test(link.icam || '') ? 'no camera service' : 'camera service not there yet')
                    : 'the camera state could not be read');
                schedule(p.xv ? XV_MS : CHECK_MS);
                return null;
            }
            if (p.xv) return xvCheck(p, xs, ss);
            // never asked over (both states, before any ask): a parking view, a crash recording, another app's DR view
            const busy = ss.find(parking) || ss.find((x) => foreign(p, x));
            if (busy) set('refused', parking(busy) ? 'a parking view has the cameras' : `another app has the cameras (${stateText(busy)})`);
            else if (p.tries < TRIES) return ask(VIEW);
            else if (!px.icam) set('refused', /^ERR/.test(link.icam || '') ? 'no camera service' : 'camera service not there yet');
            else if (notReady(s)) set('refused', 'the cameras are not ready');
            else if (p.fb < FALLBACK.length) {
                if (FALLBACK[p.fb] === REAR) p.rearBefore = ss.some((x) => drView(x) === REAR);   // already there: not ours, no proof
                return ask(FALLBACK[p.fb++]);
            } else if (p.asked === REAR && ss.some((x) => drView(x) === REAR) && !p.rearBefore) {
                p.rearOnly = true;
                set('rearonly', 'rear camera only');
                return camRelease().then(() => schedule());
            } else if (!p.xvSpent && px.xv && isOff(xs)) {
                log(`camera: ICAM2Proxy gave no front view (${stateText(s)}), asking XView3D (changePerspective)`);
                p.xv = { i: 0, asks: 0 }; p.asked = null;
                return xvAsk(p);
            } else set('refused', `no front view given (${stateText(s)})`);
            schedule();
            return null;
        }).catch((e) => { log('camera request: check failed:', errText(e)); if (period === p) schedule(); });
    }

    function endPeriod() {
        const ep = epoch, was = camCookie !== null || attaching || xvMine;
        period = null; staleSince = null; gen++;
        return release(ep).then(() => {
            if (epoch !== ep) return;                           // a new period started meanwhile: its states, not these
            if (was) set('released', 'released');
            set('idle', 'not needed');
        }).catch((e) => log('camera request: release failed:', errText(e)));
    }

    function fresh() {
        try { return now() - fs.statSync(file).mtime.getTime() < FRESH_MS && String(fs.readFileSync(file, 'utf8')).trim() === 'front'; } catch (e) { return false; }
    }
    function read() {
        if (stopped) return;
        if (fresh()) {
            staleSince = null;
            if (!period) {
                period = { epoch: ++epoch, tries: 0, fb: 0, asked: null, views: [], rearBefore: false, rearOnly: false, xv: null, xvSpent: false, sticky: false };
                if (memo && memo.path === 'xv') {                   // the XView3D path gave it before: from its candidate
                    const i = XV_TRY.findIndex((c) => c[0] === memo.application && c[1] === memo.perspective);
                    Object.assign(period, { tries: TRIES, fb: FALLBACK.length, xv: { i, asks: 0 }, sticky: true });
                    log(`camera: the XView3D path gave the front view before (${memo.application} / ${memo.perspective}), asked first`);
                }
                schedule();                                         // (first: a listener throwing in set() stalls nothing)
                set('waiting', 'checking the camera');
            }
        } else if (period) {
            if (staleSince === null) staleSince = now();
            else if (now() - staleSince >= FRESH_MS) endPeriod();
        }
    }
    function loop() {
        try { read(); } catch (e) { log('camera request: read failed:', errText(e)); }
        setTimer(loop, READ_MS);
    }

    api.status = () => ({ state, text, tries: period ? period.tries : 0, attached: camCookie !== null });
    api.start = () => { Object.keys(IF).forEach(connect); loop(); };
    // app shutdown: no check, ask or period after this (a check due in the second before the exit would ask again)
    api.release = () => { stopped = true; period = null; staleSince = null; gen++; return release(epoch); };
    return api;
}

module.exports = { create, applied, drView, notReady, parking, FRONT };

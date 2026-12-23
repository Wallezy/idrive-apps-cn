'use strict';

// Ready-sized illustrations live in the app's data pack. Decode on first use
// so opening an unrelated screen never loads the entire gallery.
const path = require('path');
const {setImage} = require('./record');
const packs = require('./pack');

function open(dir, file, firstId) {
    const images = new Map();
    let pack;
    return function draw(cv, name, x, y) {
        if (!images.has(name)) {
            let item = null;
            try {
                if (!pack) pack = packs.open(path.join(dir, file));
                const {w,h,rgba} = pack.json(name + '.json');
                if (w && h && rgba) {
                    const pixels = Buffer.from(rgba, 'base64');
                    if (pixels.length === w * h * 4) {
                        const id = firstId + images.size;
                        setImage(id,w,h,pixels,true);
                        item = {id,w,h};
                    }
                }
            } catch (_) { /* Let the page draw its fallback. */ }
            images.set(name,item);
        }
        const item = images.get(name);
        if (!item) return false;
        cv.image(item.id,x,y,item.w,item.h);
        return true;
    };
}

module.exports = {open};

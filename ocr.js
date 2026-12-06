'use strict';
const path = require('path');
const { createWorker } = require('tesseract.js');

// Packaged apps keep native-style resources outside app.asar.
const real = (p) => p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

/** Reads the text from a list of image buffers. Works offline with the bundled English data. */
async function recognize(buffers, onProgress) {
  const worker = await createWorker('eng', 1, {
    langPath: real(path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int')),
    corePath: real(path.dirname(require.resolve('tesseract.js-core/package.json'))),
    workerPath: real(require.resolve('tesseract.js/src/worker-script/node/index.js')),
    cacheMethod: 'none',
    gzip: true,
  });
  try {
    const parts = [];
    for (let i = 0; i < buffers.length; i++) {
      const { data } = await worker.recognize(buffers[i]);
      parts.push(data.text.trim());
      if (onProgress) onProgress((i + 1) / buffers.length);
    }
    return parts.join('\n\n');
  } finally {
    await worker.terminate();
  }
}

module.exports = { recognize };

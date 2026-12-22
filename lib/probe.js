'use strict';
const { execFile } = require('child_process');

// Reads duration and size with ffprobe when it is installed. Returns null when it is not,
// which only means the app can't warn about aspect ratio or length.
function probe(file) {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { timeout: 20000 }, (err, out) => {
        if (err) return resolve(null);
        try {
          const j = JSON.parse(out);
          const v = (j.streams || []).find((s) => s.codec_type === 'video');
          resolve({
            duration: parseFloat(j.format && j.format.duration) || null,
            width: (v && v.width) || null,
            height: (v && v.height) || null,
          });
        } catch { resolve(null); }
      });
  });
}

module.exports = { probe };

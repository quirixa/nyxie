// server/services/imageSniff.js — verify an uploaded "image" really is one,
// by its leading bytes, instead of trusting the filename extension.
const fs = require('fs');

function hasImageSignature(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const b = Buffer.alloc(12);
    const n = fs.readSync(fd, b, 0, 12, 0);
    if (n < 12) return false;
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;                              // JPEG
    if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // PNG
    if (b.slice(0, 4).toString('latin1') === 'GIF8') return true;                                  // GIF
    if (b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return true; // WebP
    return false;
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

// Express helper: returns true if OK; otherwise deletes the file, responds 400, returns false.
function rejectIfNotImage(req, res) {
  if (hasImageSignature(req.file.path)) return true;
  try { fs.unlinkSync(req.file.path); } catch (_) {}
  res.status(400).json({ error: 'That file is not a valid image (JPG, PNG, GIF or WebP).' });
  return false;
}

module.exports = { hasImageSignature, rejectIfNotImage };

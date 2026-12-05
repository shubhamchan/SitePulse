/**
 * Report file storage. Default: local folder (REPORT_DIR, default server/reports).
 * Keys are plain file names (no folders), so a key can never point outside the folder.
 * To use S3 / Azure Blob instead, implement the same four functions.
 */
const path = require('node:path');
const fs = require('node:fs');

const ROOT = process.env.REPORT_DIR ? path.resolve(process.env.REPORT_DIR) : path.join(__dirname, '..', '..', 'reports');
const safeKey = (key) => path.basename(String(key || '')).replace(/[^\w.\-]/g, '_');
const toBuffer = (data) => (Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? Buffer.from(new Uint8Array(data)) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(data));

async function save(key, data) {
  await fs.promises.mkdir(ROOT, { recursive: true });
  const k = safeKey(key);
  const buf = toBuffer(data);
  await fs.promises.writeFile(path.join(ROOT, k), buf);
  return { key: k, size: buf.length };
}
const read = async (key) => fs.promises.readFile(path.join(ROOT, safeKey(key)));
const exists = async (key) => fs.promises.access(path.join(ROOT, safeKey(key))).then(() => true, () => false);
const remove = async (key) => fs.promises.unlink(path.join(ROOT, safeKey(key))).catch(() => {});

module.exports = { save, read, exists, remove, ROOT };

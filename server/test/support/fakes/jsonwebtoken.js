// Stand-in for jsonwebtoken (not installed in this sandbox). Signs with HMAC-SHA256, no expiry checks beyond exp.
const crypto = require('node:crypto');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
module.exports = {
  sign(payload, secret, opts = {}) {
    const body = { ...payload, iat: Math.floor(Date.now() / 1000), ...(opts.expiresIn ? { exp: Math.floor(Date.now() / 1000) + 7 * 86400 } : {}) };
    const head = b64({ alg: 'HS256', typ: 'JWT' });
    const data = `${head}.${b64(body)}`;
    return `${data}.${crypto.createHmac('sha256', secret).update(data).digest('base64url')}`;
  },
  verify(token, secret) {
    const [h, p, s] = String(token).split('.');
    if (!s || crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url') !== s) throw new Error('invalid signature');
    const body = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (body.exp && body.exp < Date.now() / 1000) throw new Error('jwt expired');
    return body;
  },
};

// Stand-in for bcryptjs (not installed in this sandbox). NOT secure; tests and demo only.
const tag = (p) => `fake$${Buffer.from(String(p)).toString('base64')}`;
module.exports = { hash: async (p) => tag(p), compare: async (p, h) => tag(p) === h, hashSync: tag, compareSync: (p, h) => tag(p) === h };

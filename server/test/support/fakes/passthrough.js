// cors / helmet / morgan / express-rate-limit stand-in: middleware factory that does nothing.
const factory = () => (req, res, next) => next();
factory.default = factory;
factory.rateLimit = factory;
module.exports = factory;

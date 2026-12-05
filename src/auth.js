const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const key = await scrypt(password, salt, 64);

    return `${salt}:${key.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
    const parts = storedHash.split(':');

    if (parts.length !== 2) return false;

    const [salt, keyHex] = parts;
    const storedKey = Buffer.from(keyHex, 'hex');

    if (storedKey.length !== 64) return false;

    const key = await scrypt(password, salt, 64);

    return crypto.timingSafeEqual(key, storedKey);
}

module.exports = {
    hashPassword,
    verifyPassword
};

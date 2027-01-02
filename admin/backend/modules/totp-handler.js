import { createHmac, randomBytes } from 'node:crypto';

const base32Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const stepSeconds = 30;

// RFC 6238 (SHA-1, 6 digits, 30 seconds), the defaults of authenticator apps
class TotpHandler {
    generateSecret() {
        // 32 base32 characters = 160 bits
        return [...randomBytes(32)].map(e => base32Chars[e & 31]).join('');
    }

    isValidSecret(secret) {
        return /^[A-Z2-7]{32}$/.test(secret);
    }

    decodeBase32(text) {
        const bits = [...text].map(e => base32Chars.indexOf(e).toString(2).padStart(5, '0')).join('');
        return Buffer.from(bits.match(/.{8}/g).map(e => parseInt(e, 2)));
    }

    generateCode(secret, step) {
        const counter = Buffer.alloc(8);
        counter.writeBigUInt64BE(BigInt(step));

        const hash = createHmac('sha1', this.decodeBase32(secret)).update(counter).digest();
        const offset = hash[hash.length - 1] & 0x0f;
        return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
    }

    // returns the matched time step, or null. steps up to lastStep are refused, so a code works only once
    verify(secret, code, lastStep = 0) {
        const now = Math.floor(Date.now() / 1000 / stepSeconds);
        const text = String(code ?? '').replace(/\s/g, '');

        // allow 30 seconds of clock difference
        return [now - 1, now, now + 1].find(step => step > lastStep && this.generateCode(secret, step) === text) ?? null;
    }

    getUri(secret, account) {
        const issuer = encodeURIComponent('Nginx WebUI');
        return `otpauth://totp/${issuer}:${encodeURIComponent(account)}?secret=${secret}&issuer=${issuer}`;
    }
}

const defaultHandler = new TotpHandler();
export default defaultHandler;

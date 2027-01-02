import fs from 'fs';
import dayjs from 'dayjs';
import logger from './logger.js';
import cryptoHandler from './crypto-handler.js';
import totpHandler from './totp-handler.js';
import * as writeFileAtomic from 'write-file-atomic';

const usernameRegex = /^[A-Za-z0-9_.@-]{1,64}$/;

const minPasswordLength = 10;
const maxPasswordBytes = 72; // bcrypt ignores the rest
const weakWords = ['password', 'qwerty', '1q2w3e', '12345', 'admin'];

// methods returning text return an error message, or '' on success
class LoginHandler {
    constructor(options = {}) {
        this.passwordFile = options.passwordFile ?? '/data/password.json';
        this.maxTryCount = options.maxTryCount ?? 20;
    }

    loadPassword() {
        try {
            return JSON.parse(fs.readFileSync(this.passwordFile));
        }
        catch (e) {
            return {};
        }
    }

    savePassword(userList) {
        writeFileAtomic.sync(this.passwordFile, JSON.stringify(userList, null, '\t'));
    }

    // own properties only, so that names like '__proto__' or 'toString' are never a user
    findUser(userList, user) {
        return Object.hasOwn(userList, user) ? userList[user] : null;
    }

    checkPasswordRule(user, password) {
        const text = String(password ?? '');
        const lower = text.toLowerCase();

        if (text.length < minPasswordLength) return `password is too short. (at least ${minPasswordLength} characters)`;
        if (Buffer.byteLength(text) > maxPasswordBytes) return `password is too long. (max ${maxPasswordBytes} bytes)`;
        if (!/\p{L}/u.test(text) || !/[^\p{L}\s]/u.test(text)) return 'password needs both letters and numbers (or symbols).';
        if (new Set(lower).size < 5) return 'password repeats the same characters too much.';
        if (user.length >= 3 && lower.includes(user.toLowerCase())) return 'password must not contain the username.';

        const weakWord = weakWords.find(e => lower.includes(e));
        return weakWord ? `password is too easy to guess. (contains '${weakWord}')` : '';
    }

    setPassword(userInfo, password) {
        userInfo.password = cryptoHandler.hashPassword(password);
        userInfo.tryCount = 0;
        userInfo.tokenValidAfter = Math.floor(Date.now() / 1000); // log out existing sessions
    }

    // returns { errorMessage, needCode }
    login(user, password, code) {
        const userList = this.loadPassword();
        const userInfo = this.findUser(userList, user);

        if (!userInfo) {
            return { errorMessage: 'username or password invalid' };
        }

        if (userInfo.tryCount >= this.maxTryCount) {
            return { errorMessage: 'account locked. (too many attempt / please read github document)' };
        }

        // a wrong code counts like a wrong password, and only a complete login resets the count
        const fail = errorMessage => {
            userInfo.tryCount = (userInfo.tryCount || 0) + 1;
            this.savePassword(userList);
            return { errorMessage };
        };

        if (!cryptoHandler.comparePassword(String(password ?? ''), userInfo.password)) {
            return fail('username or password invalid');
        }

        if (userInfo.totp) {
            if (!code) return { errorMessage: '', needCode: true };

            const step = totpHandler.verify(userInfo.totp.secret, code, userInfo.totp.lastStep);
            if (step === null) return { ...fail('invalid code. (a code can be used only once)'), needCode: true };

            userInfo.totp.lastStep = step;
        }

        userInfo.tryCount = 0;
        userInfo.lastLogin = dayjs().toISOString();
        this.savePassword(userList);

        return { errorMessage: '' };
    }

    // false if the user was deleted or the password was changed after the token was issued
    isTokenValid({ user, iat }) {
        const userInfo = this.findUser(this.loadPassword(), user);
        return !!userInfo && iat >= (userInfo.tokenValidAfter || 0);
    }

    getUsers() {
        return Object.entries(this.loadPassword()).map(([user, info]) => ({
            user,
            totpEnabled: !!info.totp,
            locked: info.tryCount >= this.maxTryCount,
            lastLogin: info.lastLogin
        }));
    }

    addUser(user, password) {
        if (!usernameRegex.test(user) || user in {}) {
            return 'invalid username. (allowed: A-Z a-z 0-9 _ . @ -, max 64 characters)';
        }

        const userList = this.loadPassword();
        if (this.findUser(userList, user)) return 'user already exists.';

        const ruleError = this.checkPasswordRule(user, password);
        if (ruleError) return ruleError;

        userList[user] = {};
        this.setPassword(userList[user], password);
        this.savePassword(userList);
        return '';
    }

    deleteUser(user) {
        const userList = this.loadPassword();
        if (!this.findUser(userList, user)) return 'no such user.';

        delete userList[user];
        this.savePassword(userList);
        return '';
    }

    changePassword(user, password) {
        const userList = this.loadPassword();
        const userInfo = this.findUser(userList, user);
        if (!userInfo) return 'no such user.';

        const ruleError = this.checkPasswordRule(user, password);
        if (ruleError) return ruleError;

        this.setPassword(userInfo, password);
        this.savePassword(userList);
        return '';
    }

    // the code proves that the authenticator app is registered correctly
    enableTotp(user, secret, code) {
        const userList = this.loadPassword();
        const userInfo = this.findUser(userList, user);
        if (!userInfo) return 'no such user.';
        if (userInfo.totp) return 'two-factor authentication is already enabled.';
        if (!totpHandler.isValidSecret(secret)) return 'invalid secret.';

        const step = totpHandler.verify(secret, code);
        if (step === null) return 'invalid code. check the time of the server and your phone.';

        userInfo.totp = { secret, lastStep: step };
        this.savePassword(userList);
        return '';
    }

    // also for 'npm run disable2fa'
    disableTotp(user) {
        const userList = this.loadPassword();
        const userInfo = this.findUser(userList, user);
        if (!userInfo) return 'no such user.';

        delete userInfo.totp;
        this.savePassword(userList);
        return '';
    }

    // for 'npm run password'
    resetPassword(user) {
        const userList = this.loadPassword();
        const password = cryptoHandler.generateRandomHex(16);

        userList[user] = this.findUser(userList, user) ?? {};
        this.setPassword(userList[user], password);
        this.savePassword(userList);

        logger.info(`initial password: ${password}`);
        logger.info(`change password and reset count: ${user}`);
    }
}

const defaultHandler = new LoginHandler();
export default defaultHandler;

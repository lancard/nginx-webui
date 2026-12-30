import fs from 'fs';
import logger from './logger.js';
import * as writeFileAtomic from 'write-file-atomic';

const maxCount = 100;
const maxMessageLength = 500;

// results of background work, shown in the bell menu of the admin UI
class NotificationHandler {
    constructor(options = {}) {
        this.file = options.file || '/data/notifications.json';
        this.list = this.load(); // newest first
    }

    load() {
        try {
            const list = JSON.parse(fs.readFileSync(this.file));
            return Array.isArray(list) ? list : [];
        }
        catch (e) {
            return [];
        }
    }

    save() {
        try {
            writeFileAtomic.sync(this.file, JSON.stringify(this.list, null, '\t'));
        }
        catch (e) {
            logger.error("Failed to save notifications: " + e);
        }
    }

    // level: success, info, warning, error
    // key: skip if a notification with the same key already exists
    add(level, title, message = '', key = undefined) {
        if (key && this.list.some(e => e.key == key)) return;

        const id = (this.list[0]?.id || 0) + 1;
        this.list.unshift({ id, time: new Date().toISOString(), level, title, message: String(message).slice(0, maxMessageLength), key, read: false });
        this.list = this.list.slice(0, maxCount);
        this.save();
    }

    // only up to the last one the user has seen
    markRead(lastId) {
        this.list.forEach(e => { if (e.id <= lastId) e.read = true; });
        this.save();
    }
}

const defaultHandler = new NotificationHandler();
export default defaultHandler;

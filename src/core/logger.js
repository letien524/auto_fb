'use strict';

/**
 * Logger nhẹ: vừa ghi ra console, vừa đẩy vào Store để hiển thị trên GUI,
 * đồng thời phát sự kiện realtime cho renderer qua callback onLog.
 */
class Logger {
  constructor(store, onLog) {
    this.store = store;
    this.onLog = onLog || (() => {});
  }

  _write(status, message, meta = {}) {
    const entry = this.store.addLog(Object.assign({ status, message }, meta));
    const line = `[${entry.time}] ${status.toUpperCase()} ${message}`;
    if (status === 'error') console.error(line);
    else console.log(line);
    try { this.onLog(entry); } catch (_) {}
    return entry;
  }

  info(message, meta) { return this._write('info', message, meta); }
  success(message, meta) { return this._write('success', message, meta); }
  warn(message, meta) { return this._write('warn', message, meta); }
  error(message, meta) { return this._write('error', message, meta); }
}

module.exports = { Logger };

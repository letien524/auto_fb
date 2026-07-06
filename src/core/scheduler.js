'use strict';

const schedule = require('node-schedule');

/**
 * Bọc node-schedule. Với mỗi schedule đang bật, đăng ký 1 job:
 *  - type 'once'      : chạy 1 lần vào thời điểm `at` (ISO datetime).
 *  - type 'recurring' : chạy lặp theo `cron` (chuẩn 5 trường: "m h * * dow").
 * Khi tới giờ sẽ gọi callback onFire(scheduleId) do main.js cung cấp.
 */
class Scheduler {
  constructor(store, onFire, logger) {
    this.store = store;
    this.onFire = onFire;
    this.log = logger;
    this.jobs = new Map(); // scheduleId -> node-schedule Job
  }

  /** Nạp lại toàn bộ job từ store (gọi lúc khởi động và mỗi khi có thay đổi). */
  reloadAll() {
    this.cancelAll();
    for (const sch of this.store.list('schedules')) {
      if (sch.enabled) this.register(sch);
    }
  }

  register(sch) {
    this.cancel(sch.id);
    let spec = null;
    if (sch.type === 'once') {
      const when = new Date(sch.at);
      if (isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        this.log && this.log.warn(`Lịch "${sch.name}" có thời điểm trong quá khứ, bỏ qua.`);
        return;
      }
      spec = when;
    } else if (sch.type === 'recurring') {
      spec = sch.cron;
    }
    if (!spec) return;

    const job = schedule.scheduleJob(spec, () => {
      Promise.resolve(this.onFire(sch.id)).catch(err => {
        this.log && this.log.error('Lỗi khi chạy lịch: ' + (err && err.message));
      });
      // lịch 'once' tự huỷ sau khi chạy
      if (sch.type === 'once') this.cancel(sch.id);
    });

    if (job) {
      this.jobs.set(sch.id, job);
      const next = job.nextInvocation();
      this.store.update('schedules', sch.id, { nextRun: next ? next.toISOString() : null });
    }
  }

  cancel(scheduleId) {
    const job = this.jobs.get(scheduleId);
    if (job) { job.cancel(); this.jobs.delete(scheduleId); }
  }

  cancelAll() {
    for (const job of this.jobs.values()) job.cancel();
    this.jobs.clear();
  }

  /** Xây cron 5 trường từ lựa chọn thân thiện trên GUI. */
  static buildCron({ hour, minute, weekdays }) {
    const dow = (weekdays && weekdays.length) ? weekdays.join(',') : '*';
    return `${minute} ${hour} * * ${dow}`;
  }
}

module.exports = { Scheduler };

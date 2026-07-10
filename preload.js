'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // đọc toàn bộ dữ liệu
  getAll: () => ipcRenderer.invoke('data:all'),

  // phiên bản = thời điểm cập nhật gần nhất
  getAppInfo: () => ipcRenderer.invoke('app:info'),

  // accounts
  addAccount: (data) => ipcRenderer.invoke('account:add', data),
  updateAccount: (id, patch) => ipcRenderer.invoke('account:update', { id, patch }),
  removeAccount: (id) => ipcRenderer.invoke('account:remove', id),
  loginAccount: (id) => ipcRenderer.invoke('account:login', id),
  checkAccount: (id) => ipcRenderer.invoke('account:check', id),
  importAccountCookies: (id, cookies) => ipcRenderer.invoke('account:importCookies', { id, cookies }),
  testAccountProxy: (id) => ipcRenderer.invoke('account:testProxy', id),
  assignProxies: (pairs) => ipcRenderer.invoke('account:assignProxies', pairs),
  fetchAccountGroups: (id) => ipcRenderer.invoke('account:fetchGroups', id),

  // groups
  addGroup: (data) => ipcRenderer.invoke('group:add', data),
  updateGroup: (id, patch) => ipcRenderer.invoke('group:update', { id, patch }),
  removeGroup: (id) => ipcRenderer.invoke('group:remove', id),
  removeGroups: (ids) => ipcRenderer.invoke('group:removeMany', ids),
  setGroupsCategory: (ids, category) => ipcRenderer.invoke('group:setCategoryMany', { ids, category }),
  addGroupsBulk: (text, category) => ipcRenderer.invoke('group:addBulk', { text, category }),
  addSelectedGroups: (groups, category) => ipcRenderer.invoke('group:addSelected', { groups, category }),
  exportGroups: () => ipcRenderer.invoke('group:export'),
  importGroups: () => ipcRenderer.invoke('group:import'),

  // posts
  addPost: (data) => ipcRenderer.invoke('post:add', data),
  updatePost: (id, patch) => ipcRenderer.invoke('post:update', { id, patch }),
  removePost: (id) => ipcRenderer.invoke('post:remove', id),
  pickMedia: () => ipcRenderer.invoke('post:pickMedia'),

  // schedules
  addSchedule: (data) => ipcRenderer.invoke('schedule:add', data),
  updateSchedule: (id, patch) => ipcRenderer.invoke('schedule:update', { id, patch }),
  removeSchedule: (id) => ipcRenderer.invoke('schedule:remove', id),
  runSchedule: (id) => ipcRenderer.invoke('schedule:runNow', id),

  // đăng ngay
  postNow: (data) => ipcRenderer.invoke('post:now', data),

  // chiến dịch (nhiều tài khoản)
  startCampaign: (data) => ipcRenderer.invoke('campaign:start', data),
  scheduleCampaign: (data) => ipcRenderer.invoke('campaign:schedule', data),

  // campaign đã lưu (list + form)
  saveCampaign: (data) => ipcRenderer.invoke('campaign:save', data),
  removeCampaign: (id) => ipcRenderer.invoke('campaign:remove', id),
  duplicateCampaign: (id) => ipcRenderer.invoke('campaign:duplicate', id),
  runStoredCampaign: (id) => ipcRenderer.invoke('campaign:run', id),
  continueCampaign: (id) => ipcRenderer.invoke('campaign:continue', id),      // chạy tiếp campaign dở dang
  listInterruptedCampaigns: () => ipcRenderer.invoke('campaign:interrupted'),
  generateCampaign: (id) => ipcRenderer.invoke('campaign:generate', id),
  updateCampaignContent: (id, variations) => ipcRenderer.invoke('campaign:updateContent', { id, variations }),

  // seeding (react + comment bài đã đăng)
  generateSeedComments: (id, count) => ipcRenderer.invoke('campaign:generateSeedComments', { id, count }),
  updateSeedComments: (id, comments) => ipcRenderer.invoke('campaign:updateSeedComments', { id, comments }),
  addSeedComment: (text) => ipcRenderer.invoke('seedComment:add', text),
  updateSeedComment: (id, text) => ipcRenderer.invoke('seedComment:update', { id, text }),
  removeSeedComment: (id) => ipcRenderer.invoke('seedComment:remove', id),
  addSeedCommentsBulk: (text) => ipcRenderer.invoke('seedComment:addBulk', text),

  // chạy lại các bản ghi lịch sử được chọn (mọi trạng thái)
  rerunSelected: (ids) => ipcRenderer.invoke('campaign:rerunSelected', ids),
  dismissSession: () => ipcRenderer.invoke('session:dismiss'),

  // điều khiển chiến dịch đang chạy (accountId rỗng = toàn bộ)
  pauseCampaign: (accountId) => ipcRenderer.invoke('campaign:pause', accountId),
  resumeCampaign: (accountId) => ipcRenderer.invoke('campaign:resume', accountId),
  stopCampaign: (accountId) => ipcRenderer.invoke('campaign:stop', accountId),

  // sinh biến thể nội dung
  spinGenerate: (content, count) => ipcRenderer.invoke('spin:generate', { content, count }),

  // settings & logs
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),
  logMessage: (level, message) => ipcRenderer.invoke('log:write', { level, message }),

  // history
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  exportHistory: (rows) => ipcRenderer.invoke('history:export', rows),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  openFile: (p) => ipcRenderer.invoke('open:file', p),

  // realtime events
  onLog: (cb) => ipcRenderer.on('log:new', (_e, entry) => cb(entry)),
  onStart: (cb) => ipcRenderer.on('posting:start', (_e, p) => cb(p)),
  onProgress: (cb) => ipcRenderer.on('posting:progress', (_e, p) => cb(p)),
  onResult: (cb) => ipcRenderer.on('posting:result', (_e, p) => cb(p)),
  onDone: (cb) => ipcRenderer.on('posting:done', (_e, p) => cb(p)),
  onFetchProgress: (cb) => ipcRenderer.on('fetch:progress', (_e, p) => cb(p)),
  onHistoryRec: (cb) => ipcRenderer.on('history:rec', (_e, rec) => cb(rec)),
  onActivity: (cb) => ipcRenderer.on('activity:update', (_e, p) => cb(p)),
  onCampaignChanged: (cb) => ipcRenderer.on('campaign:changed', (_e, c) => cb(c))
});

'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');

const base = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'POOF')
  : path.join(os.tmpdir(), 'POOF');

const dirs = {
  base,
  quarantine: path.join(base, 'Quarantine'),
  backups: path.join(base, 'Backups'),
  reports: path.join(base, 'Reports'),
  logs: path.join(base, 'Logs'),
  cache: path.join(base, 'Cache')
};

function ensure() {
  for (const d of Object.values(dirs)) {
    try { fs.mkdirSync(d, { recursive: true }); } catch (_) {}
  }
}

module.exports = { ...dirs, ensure };

'use strict';
const { runJson } = require('./ps');

async function info() {
  const res = await runJson('firmware.ps1', [], { timeout: 45000 });
  if (!res || res.__error) return { error: (res && res.__error) || 'could not read firmware information' };
  return res;
}

async function rebootToFirmware() {
  const res = await runJson('firmware.ps1', ['-RebootToFirmware'], { timeout: 45000 });
  if (!res || res.__error) return { rebooted: false, message: (res && res.__error) || 'failed' };
  return res;
}

module.exports = { info, rebootToFirmware };

const fs = require('fs');
const path = require('path');

const workspaceRoot = path.resolve(__dirname, '../../../..');

function loadConfig() {
  const file = process.env.FACTORY_ENV_FILE || path.join(workspaceRoot, 'local/config/factory.env');
  const values = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const text = line.trim();
      const equals = text.indexOf('=');
      if (text && !text.startsWith('#') && equals > 0) {
        values[text.slice(0, equals).trim()] = text.slice(equals + 1).trim();
      }
    }
  }
  return values;
}

module.exports = { loadConfig, workspaceRoot };

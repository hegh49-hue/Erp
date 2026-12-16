// Thin wrapper so backend route code can append a diagnostic line to the same main.log the
// Electron host writes its own boot log to (electron/backendHost.js sets MAIN_LOG_FILE in
// this process's environment before requiring server.js). Outside Electron (plain `node
// src/server.js`, as in tests) MAIN_LOG_FILE is unset, so this just falls back to console —
// never throws, never blocks the request that triggered it.
const fs = require('fs');
const path = require('path');

function appLog(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] [backend] ${message}\n`;
  const logFile = process.env.MAIN_LOG_FILE;
  if (!logFile) { console.log(line.trim()); return; }
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line);
  } catch {
    /* if we can't even write the log, there's nothing more we can do about it */
  }
}

module.exports = { appLog };

const fs = require('node:fs')
const path = require('node:path')

function configureAppData(app, env = process.env) {
  const requested = Object.hasOwn(env, 'EMULSION_DATA_DIR')
    ? env.EMULSION_DATA_DIR
    : path.join(app.getPath('appData'), 'Emulsion')
  if (typeof requested !== 'string' || !path.isAbsolute(requested) ||
      (process.platform === 'win32' && path.parse(requested).root.length === 1)) {
    throw new Error('EMULSION_DATA_DIR must be a non-empty absolute directory')
  }
  const root = path.normalize(requested)
  if (path.dirname(root) === root) throw new Error('EMULSION_DATA_DIR cannot be a filesystem root')
  fs.mkdirSync(root, { recursive: true })
  app.setPath('userData', root)
  app.setPath('sessionData', root)
  app.setAppLogsPath(path.join(root, 'data', 'logs'))
  env.EMULSION_DATA_DIR = root
  return root
}

module.exports = { configureAppData }

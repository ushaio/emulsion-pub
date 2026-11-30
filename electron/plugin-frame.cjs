function isPluginFrame(frame, isAppOrigin) {
  if (!frame || !isAppOrigin(frame.url)) return false
  return new URL(frame.url).pathname.startsWith('/__plugin-ui/')
}

function blockPluginNavigation(event, isAppOrigin) {
  if (isPluginFrame(event.frame, isAppOrigin) || isPluginFrame(event.initiator, isAppOrigin)) event.preventDefault()
}

module.exports = { blockPluginNavigation }

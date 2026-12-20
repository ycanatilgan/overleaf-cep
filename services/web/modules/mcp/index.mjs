import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'

let McpModule = {}

if (process.env.MCP_ENABLED === 'true') {
  logger.debug({}, 'Enabling mcp module')

  // Shows the link in the account settings.
  Settings.enableMcp = true

  const { default: Modules } =
    await import('../../app/src/infrastructure/Modules.mjs')
  const { default: McpTokenManager } =
    await import('./app/src/McpTokenManager.mjs')
  const { default: McpRouter } = await import('./app/src/McpRouter.mjs')

  Modules.hooks.attach('expireDeletedUser', async userId => {
    try {
      await McpTokenManager.deleteAllTokens(userId)
    } catch (err) {
      logger.warn({ userId, err }, 'on user expire: failed deleting MCP tokens')
    }
  })

  McpModule = { router: McpRouter }
}

export default McpModule

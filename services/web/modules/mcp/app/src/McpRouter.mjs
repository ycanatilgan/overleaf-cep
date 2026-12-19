import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import McpController from './McpController.mjs'
import McpTokenController from './McpTokenController.mjs'

const tokenRateLimiter = new RateLimiter('mcp-tokens', {
  points: 30,
  duration: 60,
})
const linkRateLimiter = new RateLimiter('mcp-link', {
  points: 60,
  duration: 60,
})

export default {
  apply(webRouter, privateApiRouter, publicApiRouter) {
    logger.debug({}, 'Init mcp router')

    // For agents: authenticated by an MCP token, not by a session.
    publicApiRouter.post('/mcp', McpController.handle)
    // No server-sent events and no sessions, hence nothing to GET or DELETE.
    publicApiRouter.get('/mcp', McpController.methodNotAllowed)
    publicApiRouter.delete('/mcp', McpController.methodNotAllowed)
    publicApiRouter.get(
      '/mcp/download/:link_id',
      RateLimiterMiddleware.rateLimit(linkRateLimiter, { ipOnly: true }),
      McpController.download
    )
    publicApiRouter.put(
      '/mcp/upload/:link_id',
      RateLimiterMiddleware.rateLimit(linkRateLimiter, { ipOnly: true }),
      McpController.upload
    )

    // For the user, in the browser.
    const guard = [
      AuthenticationController.requireLogin(),
      RateLimiterMiddleware.rateLimit(tokenRateLimiter),
    ]
    webRouter.get('/user/mcp-tokens', ...guard, McpTokenController.getTokens)
    webRouter.post('/user/mcp-tokens', ...guard, McpTokenController.createToken)
    webRouter.delete(
      '/user/mcp-tokens/:token_id',
      ...guard,
      McpTokenController.deleteToken
    )
  },
}

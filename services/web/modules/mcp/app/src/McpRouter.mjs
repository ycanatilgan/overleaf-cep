import logger from '@overleaf/logger'
import AuthenticationController from '../../../../app/src/Features/Authentication/AuthenticationController.mjs'
import AuthorizationMiddleware from '../../../../app/src/Features/Authorization/AuthorizationMiddleware.mjs'
import RateLimiterMiddleware from '../../../../app/src/Features/Security/RateLimiterMiddleware.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import McpController from './McpController.mjs'
import McpOAuthController from './McpOAuthController.mjs'
import { limitByIp } from './McpRateLimits.mjs'
import McpTokenController from './McpTokenController.mjs'

const tokenRateLimiter = new RateLimiter('mcp-tokens', {
  points: 30,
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
      limitByIp('LINK'),
      McpController.download
    )
    publicApiRouter.put(
      '/mcp/upload/:link_id',
      limitByIp('LINK'),
      McpController.upload
    )

    // Connecting an agent: for the agent, without a session.
    const limitOAuth = limitByIp('OAUTH')
    for (const suffix of ['', '/mcp']) {
      publicApiRouter.get(
        `/.well-known/oauth-protected-resource${suffix}`,
        McpOAuthController.resourceMetadata
      )
    }
    publicApiRouter.get(
      '/.well-known/oauth-authorization-server',
      McpOAuthController.serverMetadata
    )
    publicApiRouter.post(
      '/mcp/oauth/register',
      limitOAuth,
      McpOAuthController.register
    )
    publicApiRouter.post(
      '/mcp/oauth/token',
      limitOAuth,
      McpOAuthController.token
    )
    publicApiRouter.post(
      '/mcp/oauth/revoke',
      limitOAuth,
      McpOAuthController.revoke
    )

    // For the user, in the browser.
    const guard = [
      AuthenticationController.requireLogin(),
      RateLimiterMiddleware.rateLimit(tokenRateLimiter),
    ]
    webRouter.get('/user/mcp', ...guard, McpOAuthController.connectPage)
    webRouter.get(
      '/user/mcp/authorize',
      ...guard,
      McpOAuthController.authorizePage
    )
    webRouter.post('/user/mcp/authorize', ...guard, McpOAuthController.decide)
    webRouter.get('/user/mcp-tokens', ...guard, McpTokenController.getTokens)
    webRouter.post('/user/mcp-tokens', ...guard, McpTokenController.createToken)
    webRouter.delete(
      '/user/mcp-tokens/:token_id',
      ...guard,
      McpTokenController.deleteToken
    )

    // For the editor: the agents to show next to the people who are online.
    webRouter.get(
      '/project/:project_id/mcp-agents',
      AuthorizationMiddleware.blockRestrictedUserFromProject,
      AuthorizationMiddleware.ensureUserCanReadProject,
      McpController.getActiveAgents
    )
  },
}

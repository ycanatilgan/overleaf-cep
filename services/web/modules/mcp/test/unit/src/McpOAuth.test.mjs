import crypto from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('McpOAuth', function () {
  beforeEach(async function (ctx) {
    vi.doMock('@overleaf/settings', () => ({
      default: {
        siteUrl: 'https://latex.example/',
        security: { sessionSecret: 'secret' },
      },
    }))
    ctx.oauth = await import('../../../app/src/McpOAuth.mjs')
    ctx.register = (...uris) =>
      ctx.oauth.registerClient({ client_name: 'Agent', redirect_uris: uris })
    ctx.verifier = 'v'.repeat(43)
    ctx.challenge = crypto
      .createHash('sha256')
      .update(ctx.verifier)
      .digest('base64url')
    ctx.request = (overrides = {}) => ({
      client_id: ctx.register('https://agent.example/callback').client_id,
      redirect_uri: 'https://agent.example/callback',
      response_type: 'code',
      code_challenge: ctx.challenge,
      code_challenge_method: 'S256',
      resource: 'https://latex.example/mcp',
      ...overrides,
    })
  })

  describe('clients', function () {
    it('are recognised by their id', function (ctx) {
      const { client_id: id } = ctx.register('https://agent.example/callback')
      expect(ctx.oauth.getClient(id)).to.deep.equal({
        name: 'Agent',
        redirectUris: ['https://agent.example/callback'],
      })
    })

    it('cannot make up an id or change it', function (ctx) {
      const { client_id: id } = ctx.register('https://agent.example/callback')
      const [, signature] = id.split('.')
      const other = Buffer.from(
        JSON.stringify({ n: 'x', r: ['https://evil.example/'] })
      ).toString('base64url')
      for (const bad of [
        `${other}.${signature}`,
        `${id}x`,
        `${id}.x`,
        other,
        '',
        undefined,
      ]) {
        expect(ctx.oauth.getClient(bad)).to.equal(null)
      }
    })

    it('may use https, localhost and app schemes', function (ctx) {
      ctx.register(
        'https://agent.example/cb',
        'http://localhost:3118/callback',
        'http://127.0.0.1/callback',
        'http://[::1]:80/callback',
        'cursor://anysphere.cursor/callback'
      )
    })

    it('may not use other addresses', function (ctx) {
      for (const uri of [
        'http://agent.example/cb',
        'http://localhost.evil.example/cb',
        'javascript:alert(1)',
        'data:text/html,x',
        'file:///etc/passwd',
        'https://user@agent.example/',
        'https://agent.example/#x',
        'nonsense',
      ]) {
        expect(() => ctx.register(uri), uri).to.throw(/redirect_uris/)
      }
      expect(() => ctx.oauth.registerClient({})).to.throw(/redirect_uris/)
      expect(() => ctx.oauth.registerClient(undefined)).to.throw()
    })

    it('cannot disguise their name', function (ctx) {
      const { client_name: name } = ctx.oauth.registerClient({
        client_name: `\u202eevil\n\u0000${'x'.repeat(200)}`,
        redirect_uris: ['https://agent.example/cb'],
      })
      expect(name).to.match(/^evilx+$/)
      expect(name).to.have.length(80)
    })
  })

  describe('redirect addresses', function () {
    const matches = (ctx, registered, wanted) =>
      ctx.oauth.isRegisteredRedirect({ redirectUris: [registered] }, wanted)

    it('must match exactly', function (ctx) {
      const registered = 'https://agent.example/cb'
      expect(matches(ctx, registered, registered)).to.equal(true)
      for (const wanted of [
        'https://agent.example/cb/',
        'https://agent.example/cb?x=1',
        'https://agent.example:444/cb',
        'https://evil.example/cb',
        undefined,
      ]) {
        expect(matches(ctx, registered, wanted)).to.equal(false)
      }
    })

    it('may use any port on localhost', function (ctx) {
      const registered = 'http://localhost/callback'
      expect(
        matches(ctx, registered, 'http://localhost:3118/callback')
      ).to.equal(true)
      expect(matches(ctx, registered, 'http://localhost:3118/x')).to.equal(
        false
      )
      expect(
        matches(ctx, registered, 'http://127.0.0.1:3118/callback')
      ).to.equal(false)
    })
  })

  describe('authorization requests', function () {
    it('are accepted when complete', function (ctx) {
      const { client, error } = ctx.oauth.checkAuthorizationRequest(
        ctx.request()
      )
      expect(client.name).to.equal('Agent')
      expect(error).to.equal(null)
    })

    it('are not answered to an address that is not registered', function (ctx) {
      for (const overrides of [
        { redirect_uri: 'https://evil.example/' },
        { client_id: 'x.y' },
      ]) {
        expect(
          ctx.oauth.checkAuthorizationRequest(ctx.request(overrides))
        ).to.equal(null)
      }
    })

    it('need PKCE, a code and this resource', function (ctx) {
      for (const [overrides, code] of [
        [{ code_challenge: undefined }, 'invalid_request'],
        [{ code_challenge_method: 'plain' }, 'invalid_request'],
        [{ response_type: 'token' }, 'unsupported_response_type'],
        [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
      ]) {
        expect(
          ctx.oauth.checkAuthorizationRequest(ctx.request(overrides)).error.code
        ).to.equal(code)
      }
    })
  })

  it('answers with state and issuer', function (ctx) {
    expect(
      ctx.oauth.buildRedirect('https://agent.example/cb?a=1', 's&t', {
        code: 'c',
      })
    ).to.equal(
      'https://agent.example/cb?a=1&code=c&state=s%26t&iss=https%3A%2F%2Flatex.example'
    )
  })

  it('verifies the challenge', function (ctx) {
    const { verifyChallenge } = ctx.oauth
    expect(verifyChallenge(ctx.verifier, ctx.challenge)).to.equal(true)
    expect(verifyChallenge('w'.repeat(43), ctx.challenge)).to.equal(false)
    expect(verifyChallenge(undefined, ctx.challenge)).to.equal(false)
  })
})

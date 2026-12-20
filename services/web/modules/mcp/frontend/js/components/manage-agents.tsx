import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { deleteJSON, getJSON } from '@/infrastructure/fetch-json'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import { debugConsole } from '@/utils/debugging'
import getMeta from '@/utils/meta'
import { McpPermission, McpToken } from '../../../types/api'
import CreateToken from './create-token'

/** The name of this site as agents can use it: "My LaTeX" is "my-latex". */
function getServerName() {
  const { appName } = getMeta('ol-ExposedSettings')
  const name = appName
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return name || 'latex'
}

/** How to connect an agent, and which ones are connected. */
export default function ManageAgents() {
  const { t } = useTranslation()
  const { url } = getMeta('ol-mcp')
  const serverName = getServerName()
  const [tokens, setTokens] = useState<McpToken[] | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(() => {
    getJSON<McpToken[]>('/user/mcp-tokens')
      .then(setTokens)
      .catch(err => {
        debugConsole.error(err)
        setFailed(true)
      })
  }, [])
  useEffect(load, [load])

  const remove = (id: string) => {
    setFailed(false)
    deleteJSON(`/user/mcp-tokens/${id}`)
      .then(() => setTokens(list => list?.filter(t => t.id !== id) ?? null))
      .catch(err => {
        debugConsole.error(err)
        setFailed(true)
      })
  }

  return (
    <>
      <h1 className="h3">{t('mcp_connect_agent')}</h1>
      <p>{t('mcp_connect_agent_info')}</p>

      <h2 className="h5">{t('mcp_address')}</h2>
      <Copyable id="mcp-address" content={url} />

      <h2 className="h5 mt-4">{t('mcp_how_to')}</h2>
      <p className="mb-1">
        <strong>Claude</strong> – {t('mcp_how_to_claude')}
      </p>
      <p className="mb-1">
        <strong>Claude Code</strong> – {t('mcp_how_to_claude_code')}
      </p>
      <Copyable
        id="mcp-claude-code"
        content={`claude mcp add --transport http --scope user ${serverName} ${url}`}
      />
      <p className="mb-1 mt-2">
        <strong>Codex</strong>
      </p>
      <Copyable
        id="mcp-codex"
        content={`codex mcp add ${serverName} --url ${url}`}
      />
      <p className="mt-2">{t('mcp_how_to_other')}</p>

      <h2 className="h5 mt-4">{t('mcp_connected_agents')}</h2>
      {failed && (
        <div className="notification-list mb-3">
          <Notification type="error" content={t('mcp_request_failed')} />
        </div>
      )}
      {tokens?.length === 0 && <p>{t('mcp_no_agents')}</p>}
      {tokens?.map(token => (
        <Agent key={token.id} token={token} onRemove={remove} />
      ))}

      <h2 className="h5 mt-4">{t('mcp_create_token')}</h2>
      <p>{t('mcp_create_token_info')}</p>
      <CreateToken onCreated={load} />
    </>
  )
}

function Copyable({ id, content }: { id: string; content: string }) {
  return (
    <div className="d-flex align-items-center gap-2">
      <code className="text-break">{content}</code>
      <CopyToClipboard content={content} tooltipId={id} />
    </div>
  )
}

type AgentProps = { token: McpToken; onRemove: (id: string) => void }

function Agent({ token, onRemove }: AgentProps) {
  const { t, i18n } = useTranslation()
  const { projects } = getMeta('ol-mcp')
  const [confirming, setConfirming] = useState(false)

  const labels: Record<McpPermission, string> = {
    write: t('mcp_permission_write'),
    create: t('mcp_permission_create'),
    share: t('mcp_permission_share'),
  }
  const names = token.projectIds?.map(
    id => projects.find(p => p.id === id)?.name ?? t('mcp_other_project')
  )
  const date = (value: string) =>
    new Date(value).toLocaleDateString(i18n.language)

  return (
    <div className="border rounded p-3 mb-2">
      <div className="d-flex justify-content-between align-items-start gap-3">
        <div>
          <strong>{token.name}</strong>
          {!token.isConnection && (
            <>
              {' '}
              <code>{token.accessTokenPartial}…</code>
            </>
          )}
          <div className="small">
            {names ? names.join(', ') : t('mcp_all_projects')}
          </div>
          <div className="small">
            {[
              t('mcp_permission_read'),
              ...token.permissions.map(p => labels[p]),
            ].join(', ')}
          </div>
          <div className="small">
            {t('last_used')}:{' '}
            {token.lastUsedAt ? date(token.lastUsedAt) : t('never')}
            {' · '}
            {t('expires')}: {date(token.expiresAt)}
          </div>
        </div>
        {confirming ? (
          <div className="d-flex gap-2">
            <OLButton
              variant="danger"
              size="sm"
              onClick={() => onRemove(token.id)}
            >
              {t('mcp_disconnect')}
            </OLButton>
            <OLButton
              variant="secondary"
              size="sm"
              onClick={() => setConfirming(false)}
            >
              {t('cancel')}
            </OLButton>
          </div>
        ) : (
          <OLButton
            variant="danger-ghost"
            size="sm"
            onClick={() => setConfirming(true)}
          >
            {t('mcp_disconnect')}
          </OLButton>
        )}
      </div>
    </div>
  )
}

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { postJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import useAsync from '@/shared/hooks/use-async'
import { debugConsole } from '@/utils/debugging'
import getMeta from '@/utils/meta'
import { McpAccess, McpPageData } from '../../../types/api'
import AccessFields, { isComplete, NO_ACCESS } from './access-fields'

type Props = {
  request: NonNullable<McpPageData['request']>
  client: NonNullable<McpPageData['client']>
}

/** An agent asks for access: the user decides. */
export default function AuthorizeAgent({ request, client }: Props) {
  const { t } = useTranslation()
  const { email, permissions } = getMeta('ol-mcp')
  const [access, setAccess] = useState<McpAccess>(NO_ACCESS)
  const { isLoading, isError, isSuccess, runAsync } = useAsync<{
    redirect: string
  }>()
  const isDone = isLoading || isSuccess

  const decide = (decision: McpAccess | null) => {
    runAsync(
      postJSON('/user/mcp/authorize', { body: { request, access: decision } })
    )
      .then(({ redirect }) => window.location.assign(redirect))
      .catch(debugConsole.error)
  }

  return (
    <>
      <h1 className="h3">
        {t('mcp_agent_wants_access', { name: client.name })}
      </h1>
      <p>{t('mcp_agent_wants_access_info', { email })}</p>
      <div className="notification-list mb-4">
        <Notification
          type={client.kind === 'web' ? 'info' : 'warning'}
          content={
            client.kind === 'local'
              ? t('mcp_returns_to_computer')
              : t('mcp_returns_to_host', { host: client.host })
          }
        />
      </div>

      {!isSuccess && (
        <div className="mb-4">
          <OLButton
            variant="secondary"
            onClick={() => decide({ permissions, projectIds: null })}
            disabled={isDone}
            aria-describedby="mcp-allow-everything-info"
          >
            {t('mcp_allow_everything')}
          </OLButton>
          <p id="mcp-allow-everything-info" className="small mt-1">
            {t('mcp_allow_everything_info')}
          </p>
        </div>
      )}

      <AccessFields access={access} onChange={setAccess} disabled={isDone} />

      {isError && (
        <div className="notification-list mb-3">
          <Notification type="error" content={t('mcp_request_failed')} />
        </div>
      )}
      {isSuccess ? (
        <p role="status">{t('mcp_return_to_agent')}</p>
      ) : (
        <div className="d-flex gap-2">
          <OLButton
            variant="primary"
            onClick={() => decide(access)}
            disabled={isDone || !isComplete(access)}
            isLoading={isLoading}
          >
            {t('mcp_allow_selected')}
          </OLButton>
          <OLButton
            variant="secondary"
            onClick={() => decide(null)}
            disabled={isDone}
          >
            {t('cancel')}
          </OLButton>
        </div>
      )}
    </>
  )
}

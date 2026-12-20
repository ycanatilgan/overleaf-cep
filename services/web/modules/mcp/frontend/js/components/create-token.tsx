import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { postJSON } from '@/infrastructure/fetch-json'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import useAsync from '@/shared/hooks/use-async'
import { debugConsole } from '@/utils/debugging'
import { McpAccess, McpToken } from '../../../types/api'
import AccessFields, { isComplete, NO_ACCESS } from './access-fields'

type Created = McpToken & { accessToken: string }

/** For agents that cannot send the user to the browser. */
export default function CreateToken({ onCreated }: { onCreated: () => void }) {
  const { t } = useTranslation()
  const [isOpen, setIsOpen] = useState(false)
  const [name, setName] = useState('')
  const [access, setAccess] = useState<McpAccess>(NO_ACCESS)
  const [secret, setSecret] = useState<string | null>(null)
  const { isLoading, isError, runAsync, reset } = useAsync<Created>()

  const close = () => {
    setIsOpen(false)
    setName('')
    setAccess(NO_ACCESS)
    reset()
  }

  const create = (event: React.FormEvent) => {
    event.preventDefault()
    runAsync(postJSON('/user/mcp-tokens', { body: { name, ...access } }))
      .then(({ accessToken }) => {
        setSecret(accessToken)
        close()
        onCreated()
      })
      .catch(debugConsole.error)
  }

  if (secret) {
    return (
      <>
        <div className="d-flex align-items-center gap-2 mb-2">
          <code className="text-break">{secret}</code>
          <CopyToClipboard content={secret} tooltipId="mcp-token" kind="text" />
        </div>
        <p>{t('mcp_token_shown_once')}</p>
        <OLButton variant="secondary" onClick={() => setSecret(null)}>
          {t('close')}
        </OLButton>
      </>
    )
  }
  if (!isOpen) {
    return (
      <OLButton variant="secondary" onClick={() => setIsOpen(true)}>
        {t('mcp_create_token')}
      </OLButton>
    )
  }
  return (
    <OLForm onSubmit={create}>
      <OLFormGroup controlId="mcp-token-name">
        <OLFormLabel>{t('mcp_token_name')}</OLFormLabel>
        <OLFormControl
          type="text"
          maxLength={60}
          required
          value={name}
          onChange={event => setName(event.target.value)}
        />
      </OLFormGroup>
      <AccessFields access={access} onChange={setAccess} disabled={isLoading} />
      {isError && (
        <div className="notification-list mb-3">
          <Notification type="error" content={t('mcp_request_failed')} />
        </div>
      )}
      <div className="d-flex gap-2">
        <OLButton
          type="submit"
          variant="primary"
          disabled={isLoading || !name.trim() || !isComplete(access)}
          isLoading={isLoading}
        >
          {t('mcp_create_token')}
        </OLButton>
        <OLButton variant="secondary" onClick={close} disabled={isLoading}>
          {t('cancel')}
        </OLButton>
      </div>
    </OLForm>
  )
}

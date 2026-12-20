import { renderInReactLayout } from '@/react'
import '@/utils/meta'
import '@/utils/webpack-public-path'
import '@/infrastructure/error-reporter'
import '@/i18n'
import ConnectAgentRoot from '../components/connect-agent-root'

renderInReactLayout('connect-agent-root', () => <ConnectAgentRoot />)

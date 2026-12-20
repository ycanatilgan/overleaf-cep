// Pieces shared by the tool definitions.
import { z } from '../../../../app/src/infrastructure/Validation.mjs'

export const projectId = z
  .string()
  .regex(/^[0-9a-f]{24}$/, 'must be a project id from list_projects')
  .describe('Project id, from list_projects')

export const path = z
  .string()
  .min(1)
  .max(1024)
  .describe('Path within the project, e.g. "sections/intro.tex"')

export const text = value => [{ type: 'text', text: value }]

export const READ = { readOnlyHint: true, openWorldHint: false }
export const ADD = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}
export const WRITE = { ...ADD, destructiveHint: true }

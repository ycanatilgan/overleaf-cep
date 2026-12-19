import Settings from '@overleaf/settings'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import { RateLimiter } from '../../../../app/src/infrastructure/RateLimiter.mjs'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { findDoc } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import { requireEditor, requireOwner } from './McpProjectAccess.mjs'
import { normalizeNewlines } from './McpText.mjs'
import McpTokenManager from './McpTokenManager.mjs'
import { ADD, path, projectId, text, WRITE } from './McpToolKit.mjs'

const createRateLimiter = new RateLimiter('mcp-create-project', {
  points: 20,
  duration: 60 * 60,
})

const name = z.string().trim().min(1).max(150)

async function createProject(grant, args) {
  try {
    await createRateLimiter.consume(grant.userId, 1, { method: 'userId' })
  } catch (err) {
    if (err instanceof Error) throw err
    throw new McpToolError('Too many new projects. Try again in an hour.')
  }
  const project =
    args.main_tex == null
      ? await ProjectCreationHandler.promises.createBasicProject(
          grant.userId,
          args.name
        )
      : await ProjectCreationHandler.promises.createProjectFromSnippet(
          grant.userId,
          args.name,
          normalizeNewlines(args.main_tex).split('\n')
        )
  const id = project._id.toString()
  if (grant.projectIds) await McpTokenManager.addProject(grant.tokenId, id)
  return text(
    `Created project ${JSON.stringify(args.name)} with the main document main.tex.\nProject id: ${id}\nIn the browser: ${Settings.siteUrl}/project/${id}`
  )
}

async function updateProject(grant, args) {
  if (args.name == null && args.compiler == null && args.main_file == null) {
    throw new McpToolError('Give at least one of name, compiler, main_file.')
  }
  // Check everything first, so that a refusal leaves nothing half done.
  await requireEditor(grant, args.project_id)
  if (args.name != null) await requireOwner(grant, args.project_id)
  const main =
    args.main_file != null
      ? await findDoc(args.project_id, args.main_file)
      : null

  const done = []
  if (main) {
    await EditorController.promises.setRootDoc(
      args.project_id,
      main.entity._id.toString()
    )
    done.push(`main document is ${main.path}`)
  }
  if (args.compiler != null) {
    await EditorController.promises.setCompiler(args.project_id, args.compiler)
    done.push(`compiler is ${args.compiler}`)
  }
  if (args.name != null) {
    await EditorController.promises.renameProject(args.project_id, args.name)
    done.push(`name is ${JSON.stringify(args.name)}`)
  }
  return text(`Updated: ${done.join(', ')}.`)
}

export const PROJECT_TOOLS = [
  {
    name: 'create_project',
    title: 'Create project',
    description:
      'Create a new project with a main.tex. Add further files with create_file.',
    schema: z.strictObject({
      name,
      main_tex: z
        .string()
        .max(Settings.max_doc_length)
        .optional()
        .describe('Text of main.tex; omit for a minimal article'),
    }),
    annotations: ADD,
    permission: 'create',
    run: createProject,
  },
  {
    name: 'update_project',
    title: 'Change project settings',
    description:
      'Rename a project (owner only), or change its compiler or main document, for all its members.',
    schema: z.strictObject({
      project_id: projectId,
      name: name.optional(),
      compiler: z.enum(Settings.safeCompilers).optional(),
      main_file: path
        .optional()
        .describe('Text file to be compiled as the main document'),
    }),
    annotations: { ...WRITE, idempotentHint: true },
    permission: 'write',
    run: updateProject,
  },
]

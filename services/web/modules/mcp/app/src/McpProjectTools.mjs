import Settings from '@overleaf/settings'
import EditorController from '../../../../app/src/Features/Editor/EditorController.mjs'
import ProjectCreationHandler from '../../../../app/src/Features/Project/ProjectCreationHandler.mjs'
import ProjectDuplicator from '../../../../app/src/Features/Project/ProjectDuplicator.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import { z } from '../../../../app/src/infrastructure/Validation.mjs'
import { findDoc } from './McpDocuments.mjs'
import { McpToolError } from './McpErrors.mjs'
import {
  getProjectLevel,
  requireEditor,
  requireOwner,
} from './McpProjectAccess.mjs'
import { isLimited } from './McpRateLimits.mjs'
import { normalizeNewlines } from './McpText.mjs'
import McpTokenManager from './McpTokenManager.mjs'
import { ADD, path, projectId, text, WRITE } from './McpToolKit.mjs'

const name = z.string().trim().min(1).max(150)

async function limitNewProjects(grant) {
  if (await isLimited('CREATE_PROJECT', grant.userId)) {
    throw new McpToolError('Too many new projects. Wait a minute.')
  }
}

/** The id of a new project, which the token may use from now on. */
async function adopt(grant, project) {
  const id = project._id.toString()
  if (grant.projectIds) await McpTokenManager.addProject(grant.tokenId, id)
  return `Project id: ${id}\nIn the browser: ${Settings.siteUrl}/project/${id}`
}

async function createProject(grant, args) {
  await limitNewProjects(grant)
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
  return text(
    `Created project ${JSON.stringify(args.name)} with the main document main.tex.\n${await adopt(grant, project)}`
  )
}

async function copyProject(grant, args) {
  await getProjectLevel(grant, args.project_id)
  await limitNewProjects(grant)
  const user = await UserGetter.promises.getUser(grant.userId, {
    email: 1,
    first_name: 1,
    last_name: 1,
  })
  const project = await ProjectDuplicator.promises.duplicate(
    user,
    args.project_id,
    args.name,
    [],
    {}
  )
  return text(
    `Copied to ${JSON.stringify(args.name)}. The copy belongs to the user and is not shared.\n${await adopt(grant, project)}`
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
    name: 'copy_project',
    title: 'Copy project',
    description:
      'Make a copy of a project with all its files, for example to try something out or as a template. Members, comments and history are not copied.',
    schema: z.strictObject({
      project_id: projectId,
      name: name.describe('Name of the copy'),
    }),
    annotations: ADD,
    permission: 'create',
    run: copyProject,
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

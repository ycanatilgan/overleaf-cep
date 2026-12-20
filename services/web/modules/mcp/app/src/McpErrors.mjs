// A failure the agent can act on. The message is sent to the agent as the
// result of the tool call, so it must not contain internal details.
export class McpToolError extends Error {}

const KNOWN_ERRORS = {
  DuplicateNameError: () =>
    'There is already a file or folder with this name. Nothing was changed.',
  // Messages of this error are written for users.
  InvalidNameError: err => `Not possible: ${err.message}.`,
  TooManyFilesError: () => 'The project has too many files.',
  FileTooLargeError: () => 'The file is too large.',
  ProjectSizeLimitError: () =>
    'The files of this project would exceed the size limit.',
  InvalidZipFileError: () => 'This is not a valid zip file.',
  EmptyZipFileError: () => 'The zip has no files.',
  ZipContentsTooLargeError: () => 'The contents of the zip are too large.',
  UnsupportedFileTypeError: () =>
    'This type of file cannot be the main document.',
}

/** Turn errors of the application that the agent can act on into tool errors. */
export function toToolError(err) {
  const describe = KNOWN_ERRORS[err?.name]
  return describe ? new McpToolError(describe(err)) : err
}

// 'fork' update channel: serve a local git clone of a KC3Kai fork, and update it by
// merging upstream KC3Kai into it (never discarding the fork's own commits).
//
// Uses the system git binary for real 3-way merges and conflict handling. On a conflict
// the merge is aborted, leaving the fork exactly as it was, so Damecon keeps serving the
// last working version.
import { execFile } from 'node:child_process'
import fs from 'fs'
import path from 'node:path'

const UPSTREAM_URL = 'https://github.com/KC3Kai/KC3Kai.git'

// Apps launched from Finder get a minimal PATH, so also try common install locations.
const GIT_CANDIDATES = ['git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']

let gitBinary

const run = (file, args, cwd) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (error, stdout, stderr) =>
        resolve({ ok: !error, code: error?.code, stdout: stdout.trim(), stderr: stderr.trim() }),
    )
  })

async function findGit() {
  if (gitBinary) return gitBinary
  for (const candidate of GIT_CANDIDATES) {
    if ((await run(candidate, ['--version'])).ok) return (gitBinary = candidate)
  }
  return undefined
}

/**
 * Merge upstream/<branch> into the fork's current branch.
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function updateFork(dir, branch, newProcess) {
  const gitPath = await findGit()
  if (!gitPath) return { ok: false, message: 'git not found. Install git to use the fork channel.' }
  const git = (...args) => run(gitPath, args, dir)

  if (!dir || !fs.existsSync(dir)) return { ok: false, message: `Fork location not found: ${dir}` }
  if ((await git('rev-parse', '--is-inside-work-tree')).stdout !== 'true')
    return { ok: false, message: `Fork location is not a git repository: ${dir}` }
  if (!fs.existsSync(path.join(dir, 'src', 'manifest.json')))
    return { ok: false, message: `No src/manifest.json in ${dir}; is this a KC3Kai clone?` }

  const current = await git('symbolic-ref', '--quiet', '--short', 'HEAD')
  if (!current.ok) return { ok: false, message: 'Skipped: HEAD is detached; check out a branch.' }
  const localBranch = current.stdout

  if ((await git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).ok)
    return { ok: false, message: 'Skipped: a merge is already in progress in the fork.' }

  if (!(await git('remote', 'get-url', 'upstream')).ok) {
    const added = await git('remote', 'add', 'upstream', UPSTREAM_URL)
    if (!added.ok) return { ok: false, message: `Couldn't add upstream remote: ${added.stderr}` }
  }

  const fetchProcess = newProcess('Fetching upstream KC3Kai')
  const fetched = await git('fetch', '--quiet', 'upstream', branch)
  fetchProcess.complete()
  if (!fetched.ok)
    return { ok: false, message: `Fetching upstream/${branch} failed: ${fetched.stderr}` }

  // Untracked files are fine; tracked edits could be clobbered or block the merge.
  const dirty = await git(
    'status',
    '--porcelain',
    '--untracked-files=no',
    '--ignore-submodules=all',
  )
  if (dirty.stdout) {
    const count = dirty.stdout.split('\n').length
    return {
      ok: false,
      message: `Skipped: ${count} uncommitted change${count === 1 ? '' : 's'} in the fork. Commit or stash them, then update again.`,
    }
  }

  const upstreamRef = `upstream/${branch}`
  const incoming = Number((await git('rev-list', '--count', `HEAD..${upstreamRef}`)).stdout) || 0
  if (incoming === 0) {
    await git('submodule', 'update', '--init', '--recursive')
    return { ok: true, message: `Up to date with ${upstreamRef}.` }
  }

  const mergeProcess = newProcess(`Merging ${upstreamRef}`)
  const merged = await git('merge', '--no-edit', upstreamRef)
  mergeProcess.complete()

  if (!merged.ok) {
    const conflicts = (await git('diff', '--name-only', '--diff-filter=U')).stdout
    await git('merge', '--abort')
    const head = (await git('rev-parse', '--short', 'HEAD')).stdout
    const files = conflicts ? conflicts.split('\n') : []
    return {
      ok: false,
      message: files.length
        ? `Merge conflict with ${upstreamRef} in ${files.length} file${files.length === 1 ? '' : 's'} (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}). Merge aborted; still serving ${localBranch} @ ${head}. Merge manually with: git merge ${upstreamRef}`
        : `Merging ${upstreamRef} failed: ${merged.stderr || merged.stdout}. Still serving ${localBranch} @ ${head}.`,
    }
  }

  // Check out the translations submodule at the commit the merged tree pins.
  const submodules = await git('submodule', 'update', '--init', '--recursive')
  const head = (await git('rev-parse', '--short', 'HEAD')).stdout
  return {
    ok: true,
    message:
      `Merged ${incoming} upstream commit${incoming === 1 ? '' : 's'} from ${upstreamRef} into ${localBranch} (now ${head}).` +
      (submodules.ok ? '' : ` Warning: submodule update failed: ${submodules.stderr}`),
  }
}

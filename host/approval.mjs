// dsh-safe-anything — one-shot host approval gate for MODEL-initiated scanner installs.
//
// The scanner install downloads an executable from GitHub. When the model triggers it (the
// `safe_install` host tool), the host user must approve that exact download first. DSH's approval
// seam (`ctx.approval.request`) is one-shot (`allowed-once` is the only grant) and fail-closed: a
// missing service/agent, a throwing answerer, an aborted call, or a rogue return all resolve to
// `unavailable`/`cancelled` and the download must NOT start.
//
// The panel's Install button is a direct user action (a click), so it does not go through this
// module; only the model-facing tool does.
//
// Every ask/outcome pair is appended to `<root>/consent.log` as JSONL for audit.

import fs from 'node:fs'
import path from 'node:path'

export const INSTALL_TOOL_NAME = 'safe_install'
export const APPROVAL_OUTCOMES = ['allowed-once', 'rejected', 'cancelled', 'unavailable']

export function consentLogFile(root) {
  return path.join(root, 'consent.log')
}

/** Append one audit record. Never throws: a log failure must not change the decision. */
export function appendConsentRecord(root, record) {
  if (!root) return
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.appendFileSync(consentLogFile(root), `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* audit failure is reported through the returned outcome, not by throwing */
  }
}

export function installApprovalReason({ version, root }) {
  const target = path.join(root, 'bin')
  return `dsh-safe-anything wants to download and install the official safe-anything scanner from GitHub releases (version: ${version}) into ${target}, verifying the release SHA256SUMS first. Approve once to allow this download; deny to cancel it.`
}

/**
 * Ask the host approval seam for a single-use grant to download/install the scanner.
 * Returns `{ outcome, reason, callId }`; only `allowed-once` permits the download.
 */
export async function requestInstallApproval(ctx, exec, options = {}) {
  const root = options.root
  const version = options.version || 'latest'
  const reason = installApprovalReason({ version, root })
  const callId = exec && exec.callId !== undefined ? String(exec.callId) : undefined
  const base = { at: new Date().toISOString(), tool: INSTALL_TOOL_NAME, version, reason, ...(callId ? { callId } : {}) }
  const finish = (outcome, extra = {}) => {
    appendConsentRecord(root, { ...base, outcome, ...extra })
    return { outcome, reason, callId }
  }

  let approval
  try {
    approval = ctx && typeof ctx.get === 'function' ? ctx.get('approval') : undefined
  } catch {
    approval = undefined
  }
  if (!approval || typeof approval.request !== 'function') {
    return finish('unavailable', { detail: 'no approval service is composed' })
  }
  if (!exec || exec.agent === undefined) {
    return finish('unavailable', { detail: 'the tool call has no agent to route the approval through' })
  }
  let outcome
  try {
    outcome = await approval.request({
      agent: exec.agent,
      toolName: INSTALL_TOOL_NAME,
      ...(callId !== undefined ? { callId } : {}),
      reason,
      signal: exec.signal,
    })
  } catch (error) {
    return finish('unavailable', { detail: String((error && error.message) || error).slice(0, 300) })
  }
  if (!APPROVAL_OUTCOMES.includes(outcome)) outcome = 'unavailable'
  return finish(outcome)
}

/** Model-facing explanation for a denied install (the download never started). */
export function approvalDeniedOutput(outcome) {
  switch (outcome) {
    case 'rejected':
      return 'Install not started: the host did not approve this download. If approval prompts are disabled in this session, run the install yourself from the dsh-safe-anything panel (Settings → safe-anything) — clicking Install there is a direct user action.'
    case 'cancelled':
      return 'Install not started: the approval request was cancelled (the tool call was aborted).'
    case 'unavailable':
      return 'Install blocked: no host approval channel is available to authorize a model-initiated download. Run the install yourself from the dsh-safe-anything panel (Settings → safe-anything), or enable approval prompts and retry.'
    default:
      return `Install not started: approval outcome "${outcome}".`
  }
}

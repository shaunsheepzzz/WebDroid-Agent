import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const LOCAL_ADB_API_PREFIX = '/api/local-adb'
const MAX_JSON_BODY_BYTES = 1024 * 1024
const DEFAULT_ADB_TIMEOUT_MS = 30_000

export function isLocalAdbRequest(requestUrl) {
  return parseRequestUrl(requestUrl)?.pathname.startsWith(`${LOCAL_ADB_API_PREFIX}/`) ?? false
}

export function createLocalAdbHandler({ adbPath = resolveDefaultAdbPath() } = {}) {
  return async function localAdbHandler(request, response) {
    const url = parseRequestUrl(request.url)
    if (!url || !url.pathname.startsWith(`${LOCAL_ADB_API_PREFIX}/`)) {
      sendJson(response, 404, { error: { message: 'Not found.' } })
      return
    }

    if (!isLocalRequest(request)) {
      sendJson(response, 403, { error: { message: 'Local ADB bridge only accepts localhost requests.' } })
      return
    }

    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'Method not allowed.' } }))
      return
    }

    let body
    try {
      body = await readJsonBody(request)
    } catch (caught) {
      sendJson(response, 400, { error: { message: caught instanceof Error ? caught.message : String(caught) } })
      return
    }

    try {
      if (url.pathname === `${LOCAL_ADB_API_PREFIX}/connect`) {
        await handleConnect(response, adbPath, body)
        return
      }
      if (url.pathname === `${LOCAL_ADB_API_PREFIX}/disconnect`) {
        await handleDisconnect(response, adbPath, body)
        return
      }
      if (url.pathname === `${LOCAL_ADB_API_PREFIX}/shell`) {
        await handleShell(response, adbPath, body)
        return
      }
      if (url.pathname === `${LOCAL_ADB_API_PREFIX}/screencap`) {
        await handleScreencap(response, adbPath, body)
        return
      }
      if (url.pathname === `${LOCAL_ADB_API_PREFIX}/push-install`) {
        await handlePushInstall(response, adbPath, body)
        return
      }
      sendJson(response, 404, { error: { message: 'Not found.' } })
    } catch (caught) {
      sendJson(response, 500, { error: { message: caught instanceof Error ? caught.message : String(caught) } })
    }
  }
}

function resolveDefaultAdbPath() {
  if (process.env.ADB_PATH) {
    return process.env.ADB_PATH
  }

  for (const candidate of defaultAdbPathCandidates()) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  return 'adb'
}

function defaultAdbPathCandidates() {
  if (process.platform !== 'win32') {
    return []
  }

  const localAppData = process.env.LOCALAPPDATA
  const userProfile = process.env.USERPROFILE
  const programFiles = process.env.ProgramFiles
  const programFilesX86 = process.env['ProgramFiles(x86)']

  return [
    localAppData
      ? path.join(
          localAppData,
          'Microsoft',
          'WinGet',
          'Packages',
          'Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe',
          'platform-tools',
          'adb.exe',
        )
      : null,
    localAppData ? path.join(localAppData, 'Android', 'Sdk', 'platform-tools', 'adb.exe') : null,
    userProfile
      ? path.join(userProfile, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe')
      : null,
    programFiles ? path.join(programFiles, 'Android', 'platform-tools', 'adb.exe') : null,
    programFilesX86 ? path.join(programFilesX86, 'Android', 'platform-tools', 'adb.exe') : null,
  ].filter(Boolean)
}

async function handleConnect(response, adbPath, body) {
  const address = requiredString(body?.address, 'address')
  if (!/^\[?[a-zA-Z0-9:._-]+\]?:\d{1,5}$/.test(address)) {
    throw new Error('ADB address must look like 192.168.1.10:5555.')
  }

  const connect = await runAdb(adbPath, ['connect', address], { timeoutMs: 20_000 })
  if (connect.exitCode !== 0 || /failed|unable|cannot|refused|timed out/i.test(connect.text)) {
    throw new Error(`adb connect failed: ${connect.text || `exit ${connect.exitCode}`}`)
  }

  const serial = extractConnectedSerial(connect.text) || address
  const model = await runAdbText(adbPath, ['-s', serial, 'shell', 'getprop', 'ro.product.model'])
  const brand = await runAdbText(adbPath, ['-s', serial, 'shell', 'getprop', 'ro.product.brand']).catch(() => '')
  sendJson(response, 200, {
    serial,
    name: [brand.trim(), model.trim()].filter(Boolean).join(' ') || 'Android device',
    detail: connect.text.trim(),
  })
}

async function handleDisconnect(response, adbPath, body) {
  const serial = optionalString(body?.serial)
  if (serial) {
    const result = await runAdb(adbPath, ['disconnect', serial], { timeoutMs: 10_000 })
    sendJson(response, 200, { detail: result.text.trim() })
    return
  }
  sendJson(response, 200, { detail: 'No local ADB device was connected.' })
}

async function handleShell(response, adbPath, body) {
  const serial = requiredString(body?.serial, 'serial')
  const command = requiredStringArray(body?.command, 'command')
  const result = await runAdb(adbPath, ['-s', serial, 'shell', ...command], {
    timeoutMs: numberOrDefault(body?.timeoutMs, DEFAULT_ADB_TIMEOUT_MS),
  })
  if (result.exitCode !== 0) {
    throw new Error(result.text || `adb shell exited with code ${result.exitCode}`)
  }
  sendJson(response, 200, { output: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') })
}

async function handleScreencap(response, adbPath, body) {
  const serial = requiredString(body?.serial, 'serial')
  const result = await runAdb(adbPath, ['-s', serial, 'exec-out', 'screencap', '-p'], {
    timeoutMs: 20_000,
  })
  if (result.exitCode !== 0 || result.stdout.byteLength === 0) {
    throw new Error(result.text || `adb screencap exited with code ${result.exitCode}`)
  }
  sendJson(response, 200, { base64: result.stdout.toString('base64') })
}

async function handlePushInstall(response, adbPath, body) {
  const serial = requiredString(body?.serial, 'serial')
  const remotePath = requiredString(body?.remotePath, 'remotePath')
  const base64 = requiredString(body?.base64, 'base64')
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength === 0) {
    throw new Error('APK payload is empty.')
  }
  const tempDir = await mkdtemp(path.join(tmpdir(), 'webdroid-adb-'))
  const tempApkPath = path.join(tempDir, 'adbkeyboard.apk')
  let push
  try {
    await writeFile(tempApkPath, bytes)
    push = await runAdb(adbPath, ['-s', serial, 'push', tempApkPath, remotePath], {
      timeoutMs: 30_000,
    })
    if (push.exitCode !== 0) {
      throw new Error(push.text || `adb push exited with code ${push.exitCode}`)
    }
  } finally {
    await rm(tempDir, { force: true, recursive: true }).catch(() => undefined)
  }
  const install = await runAdb(adbPath, ['-s', serial, 'shell', 'pm', 'install', '-r', remotePath], {
    timeoutMs: 60_000,
  })
  await runAdb(adbPath, ['-s', serial, 'shell', 'rm', '-f', remotePath], { timeoutMs: 10_000 }).catch(
    () => undefined,
  )
  if (install.exitCode !== 0) {
    throw new Error(install.text || `pm install exited with code ${install.exitCode}`)
  }
  sendJson(response, 200, { detail: [push.text.trim(), install.text.trim()].filter(Boolean).join('\n') })
}

function runAdbText(adbPath, args) {
  return runAdb(adbPath, args).then((result) => {
    if (result.exitCode !== 0) {
      throw new Error(result.text || `adb exited with code ${result.exitCode}`)
    }
    return result.stdout.toString('utf8')
  })
}

function runAdb(adbPath, args, { input, timeoutMs = DEFAULT_ADB_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(adbPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const stdout = []
    const stderr = []
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`adb ${args.join(' ')} timed out after ${timeoutMs}ms.`))
    }, timeoutMs)

    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`Failed to start adb. Install Android platform-tools or set ADB_PATH. ${error.message}`))
    })
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      const out = Buffer.concat(stdout)
      const err = Buffer.concat(stderr)
      resolve({ exitCode, stdout: out, stderr: err, text: [out, err].filter((part) => part.byteLength).map((part) => part.toString('utf8')).join('\n') })
    })

    if (input) {
      child.stdin.end(input)
    } else {
      child.stdin.end()
    }
  })
}

function isLocalRequest(request) {
  const address = request.socket.remoteAddress
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function extractConnectedSerial(output) {
  const match = output.match(/(?:connected to|already connected to)\s+([^\s]+)/i)
  return match?.[1]
}

function parseRequestUrl(requestUrl) {
  try {
    return new URL(requestUrl ?? '/', 'http://localhost')
  } catch {
    return null
  }
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    let bytes = 0
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      bytes += Buffer.byteLength(chunk, 'utf8')
      if (bytes > MAX_JSON_BODY_BYTES) {
        reject(new Error('Request body is too large.'))
        return
      }
      body += chunk
    })
    request.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {})
      } catch {
        reject(new Error('Request body must be valid JSON.'))
      }
    })
    request.on('error', reject)
  })
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${name} is required.`)
  }
  return value.trim()
}

function optionalString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function requiredStringArray(value, name) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${name} must be a string array.`)
  }
  return value
}

function numberOrDefault(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const SCRIPT_RUNNER_PATH = '/api/scripts/run'
const MAX_BODY_BYTES = 1024 * 1024
const SCRIPT_TIMEOUT_MS = 60_000
const RESULT_PREFIX = '__WEBDROID_SCRIPT_RESULT__'

export function isScriptRunnerRequest(requestUrl) {
  return parseRequestUrl(requestUrl)?.pathname === SCRIPT_RUNNER_PATH
}

export function createScriptRunnerHandler({
  nodePath = process.execPath,
  pythonPath = process.env.PYTHON_PATH || 'python',
  port = process.env.PORT || '8080',
} = {}) {
  return async function scriptRunnerHandler(request, response) {
    if (!isScriptRunnerRequest(request.url)) {
      sendJson(response, 404, { error: { message: 'Not found.' } })
      return
    }
    if (!isLocalRequest(request)) {
      sendJson(response, 403, { error: { message: 'Script runner only accepts localhost requests.' } })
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
      validateScriptRequest(body)
      const result = await runScript(body, {
        baseUrl: `http://127.0.0.1:${port}`,
        nodePath,
        pythonPath,
      })
      sendJson(response, 200, result)
    } catch (caught) {
      sendJson(response, 500, {
        success: false,
        summary: caught instanceof Error ? caught.message : String(caught),
      })
    }
  }
}

async function runScript(body, options) {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'webdroid-script-'))
  try {
    if (body.script.language === 'javascript') {
      const filename = path.join(tempDir, 'script.mjs')
      await writeFile(filename, jsWrapper(body.script.code), 'utf8')
      return await runChild(options.nodePath, [filename], body, options)
    }

    const filename = path.join(tempDir, 'script.py')
    await writeFile(filename, pythonWrapper(body.script.code), 'utf8')
    return await runChild(options.pythonPath, [filename], body, options)
  } finally {
    await rm(tempDir, { force: true, recursive: true }).catch(() => undefined)
  }
}

function runChild(command, args, body, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: {
        ...process.env,
        WEBDROID_BASE_URL: options.baseUrl,
        WEBDROID_SERIAL: body.serial,
        WEBDROID_SCRIPT_INPUT: JSON.stringify(body.input ?? null),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = []
    const stderr = []
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Script timed out after ${SCRIPT_TIMEOUT_MS}ms.`))
    }, SCRIPT_TIMEOUT_MS)

    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`Failed to start script runtime: ${error.message}`))
    })
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      const out = Buffer.concat(stdout).toString('utf8')
      const err = Buffer.concat(stderr).toString('utf8')
      const parsed = parseScriptResult(out)
      if (!parsed) {
        reject(new Error([`Script exited with code ${exitCode}.`, out.trim(), err.trim()].filter(Boolean).join('\n')))
        return
      }
      resolve({
        ...parsed,
        summary: parsed.summary || (parsed.success ? 'Script completed.' : 'Script failed.'),
        observations: [...(parsed.observations ?? []), ...(err.trim() ? [`stderr: ${err.trim()}`] : [])],
      })
    })
  })
}

function parseScriptResult(stdout) {
  const line = stdout
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.startsWith(RESULT_PREFIX))
  if (!line) {
    return null
  }
  const result = JSON.parse(line.slice(RESULT_PREFIX.length))
  return normalizeResult(result)
}

function jsWrapper(code) {
  return `
import vm from 'node:vm';

const RESULT_PREFIX = ${JSON.stringify(RESULT_PREFIX)};
const baseUrl = process.env.WEBDROID_BASE_URL;
const serial = process.env.WEBDROID_SERIAL;
const input = JSON.parse(process.env.WEBDROID_SCRIPT_INPUT || 'null');
const scriptCode = ${JSON.stringify(code)};

async function post(path, body) {
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.error?.message || payload?.summary || 'Request failed');
  return payload;
}

const device = (() => {
async function shell(command) { return (await post('/api/local-adb/shell', { serial, command })).output; }
return Object.freeze({
  async launchPackage(packageName) { return shell(['monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1']); },
  async openUrl(url) { return shell(['am', 'start', '-a', 'android.intent.action.VIEW', '-d', url]); },
  async tap(x, y) { return shell(['input', 'tap', String(x), String(y)]); },
  async swipe(fromX, fromY, toX, toY, durationMs = 400) { return shell(['input', 'swipe', String(fromX), String(fromY), String(toX), String(toY), String(durationMs)]); },
  async inputText(text, options = {}) { if (options.clear) { await shell(['input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A']); await shell(['input', 'keyevent', 'KEYCODE_DEL']); } return shell(['input', 'text', String(text).replace(/\\s/g, '%s')]); },
  async key(key) { return shell(['input', 'keyevent', String(key)]); },
  async screenshot() { return post('/api/local-adb/screencap', { serial }); },
  async getState() { const output = await shell(['dumpsys', 'window']); return { rawWindow: output }; },
  async getInstalledApps() { return shell(['cmd', 'package', 'query-activities', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER']); },
  async wait(ms) { await new Promise((resolve) => setTimeout(resolve, ms)); return 'waited ' + ms + 'ms'; },
});
})();

const context = vm.createContext({
  device,
  input,
  console,
  setTimeout,
  clearTimeout,
});

const normalize = (result) => typeof result === 'object' && result !== null ? result : { success: true, summary: String(result ?? 'Script completed.') };
Promise.resolve(vm.runInContext(scriptCode + '\n;main(device, input)', context))
  .then((result) => console.log(RESULT_PREFIX + JSON.stringify(normalize(result))))
  .catch((error) => console.log(RESULT_PREFIX + JSON.stringify({ success: false, summary: error?.message || String(error) })));
`
}

function pythonWrapper(code) {
  return `
import json
import os
import time
import urllib.request

RESULT_PREFIX = ${JSON.stringify(RESULT_PREFIX)}
BASE_URL = os.environ.get('WEBDROID_BASE_URL')
SERIAL = os.environ.get('WEBDROID_SERIAL')
SCRIPT_INPUT = json.loads(os.environ.get('WEBDROID_SCRIPT_INPUT') or 'null')
SCRIPT_CODE = ${JSON.stringify(code)}

def post(path, body):
    data = json.dumps(body).encode('utf-8')
    request = urllib.request.Request(BASE_URL + path, data=data, headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read().decode('utf-8'))

def shell(command):
    return post('/api/local-adb/shell', {'serial': SERIAL, 'command': command}).get('output', '')

class Device:
    def launchPackage(self, packageName):
        return shell(['monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'])
    def openUrl(self, url):
        return shell(['am', 'start', '-a', 'android.intent.action.VIEW', '-d', url])
    def tap(self, x, y):
        return shell(['input', 'tap', str(x), str(y)])
    def swipe(self, fromX, fromY, toX, toY, durationMs=400):
        return shell(['input', 'swipe', str(fromX), str(fromY), str(toX), str(toY), str(durationMs)])
    def inputText(self, text, options=None):
        options = options or {}
        if options.get('clear'):
            shell(['input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A'])
            shell(['input', 'keyevent', 'KEYCODE_DEL'])
        return shell(['input', 'text', str(text).replace(' ', '%s')])
    def key(self, key):
        return shell(['input', 'keyevent', str(key)])
    def screenshot(self):
        return post('/api/local-adb/screencap', {'serial': SERIAL})
    def getState(self):
        return {'rawWindow': shell(['dumpsys', 'window'])}
    def getInstalledApps(self):
        return shell(['cmd', 'package', 'query-activities', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'])
    def wait(self, ms):
        time.sleep(ms / 1000)
        return 'waited %sms' % ms

SAFE_BUILTINS = {
    'Exception': Exception,
    'ValueError': ValueError,
    'bool': bool,
    'dict': dict,
    'enumerate': enumerate,
    'float': float,
    'int': int,
    'len': len,
    'list': list,
    'max': max,
    'min': min,
    'print': print,
    'range': range,
    'str': str,
    'sum': sum,
}
script_globals = {'__builtins__': SAFE_BUILTINS}

try:
    exec(SCRIPT_CODE, script_globals)
    main = script_globals.get('main')
    if not callable(main):
        raise ValueError('Python script must define main(device, input).')
    result = main(Device(), SCRIPT_INPUT)
    if not isinstance(result, dict):
        result = {'success': True, 'summary': str(result if result is not None else 'Script completed.')}
except Exception as error:
    result = {'success': False, 'summary': str(error)}
print(RESULT_PREFIX + json.dumps(result, ensure_ascii=False))
`
}

function normalizeResult(value) {
  if (!isRecord(value)) {
    return { success: true, summary: String(value ?? 'Script completed.') }
  }
  return {
    success: value.success !== false,
    summary: typeof value.summary === 'string' ? value.summary : '',
    ...(Array.isArray(value.observations)
      ? { observations: value.observations.filter((item) => typeof item === 'string') }
      : {}),
    ...(isRecord(value.suggestedAction) ? { suggestedAction: value.suggestedAction } : {}),
  }
}

function validateScriptRequest(body) {
  if (!isRecord(body) || !isRecord(body.script)) {
    throw new Error('script is required.')
  }
  if (typeof body.serial !== 'string' || !body.serial.trim()) {
    throw new Error('serial is required.')
  }
  if (body.script.language !== 'javascript' && body.script.language !== 'python') {
    throw new Error('script.language must be javascript or python.')
  }
  if (typeof body.script.code !== 'string' || !body.script.code.trim()) {
    throw new Error('script.code is required.')
  }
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
      if (bytes > MAX_BODY_BYTES) {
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

function isLocalRequest(request) {
  const address = request.socket.remoteAddress
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

import type { AgentAction } from '../lib/actionTypes'
import { delayWithAbort, isAbortError, throwIfAborted } from '../lib/abortSignal'
import {
  ADB_KEYBOARD_REMOTE_APK_PATH,
  encodeAdbKeyboardText,
  findAdbKeyboardIme,
  isAndroidInputTextSafe,
} from './adbKeyboard'
import { bytesToDataUrl, parseDeviceStateFromDumpsys, parsePngSize } from './deviceParsers'
import { retryDeviceOperation, delay } from './deviceRetry'
import { DEFAULT_DEVICE_TIMING } from './deviceTiming'
import {
  DeviceBackendError,
  type DeviceBackend,
  type DeviceCommandStep,
  type DeviceInfo,
  type DeviceScriptDefinition,
  type DeviceScriptResult,
  type DeviceScreenshot,
  type DeviceState,
  type DeviceTimingConfig,
  type ExecuteActionOptions,
  type InstalledApp,
} from './deviceTypes'
import { buildInputCommandSequence } from './inputCommands'
import { parseInstalledAppsFromPackageOutput } from './installedApps'
import { assertSensitiveActionConfirmed } from './sensitiveActions'
import { preprocessScreenshotForModel } from './screenshotPreprocess'
import {
  buildDeleteScreenBrightnessCommand,
  buildDeleteScreenBrightnessModeCommand,
  buildReadScreenBrightnessCommand,
  buildReadScreenBrightnessModeCommand,
  buildSetScreenBrightnessCommand,
  buildSetScreenBrightnessModeCommand,
  normalizeScreenSetting,
  SCREEN_BRIGHTNESS_BLACKOUT_VALUE,
  SCREEN_BRIGHTNESS_MODE_MANUAL_VALUE,
  type ScreenBlackoutRestoreSettings,
} from './screenBlackoutCommands'
import {
  buildDisableStayAwakeCommand,
  buildEnableStayAwakeCommand,
  buildReadStayAwakeSettingCommand,
  buildRestoreStayAwakeSettingCommand,
  buildWakeDeviceCommand,
  normalizeStayAwakeSetting,
} from './stayAwakeCommands'
import {
  buildDumpScreenTreeCommand,
  buildReadScreenTreeCommand,
  buildRemoveScreenTreeCommand,
  parseUiAutomatorDumpXml,
} from './uiAutomator'

const LOCAL_ADB_API_PREFIX = '/api/local-adb'
const SCRIPT_RUNNER_PATH = '/api/scripts/run'
const DEVICE_READ_RECOVER_AFTER_ATTEMPT = 2

type LocalAdbClientOptions = {
  apiPrefix?: string
  fetcher?: typeof fetch
}

export class LocalAdbDeviceBackend implements DeviceBackend {
  #address = '192.168.1.10:5555'
  #apiPrefix: string
  #clipboardText: string | null = null
  #deviceInfo: DeviceInfo | null = null
  #fetcher: typeof fetch
  #installedApps: InstalledApp[] | null = null
  #preferAdbKeyboard = false
  #screenBlackoutRestoreSettings: ScreenBlackoutRestoreSettings | null = null
  #stayAwakeEnabled = false
  #stayAwakeRestoreValue: string | null = null
  #timing: DeviceTimingConfig = DEFAULT_DEVICE_TIMING

  constructor(options: LocalAdbClientOptions = {}) {
    this.#apiPrefix = options.apiPrefix ?? LOCAL_ADB_API_PREFIX
    this.#fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis)
  }

  setAddress(value: string) {
    this.#address = normalizeAdbAddress(value)
  }

  async connect(): Promise<DeviceInfo> {
    if (this.#deviceInfo) {
      await this.disconnect()
    }

    this.#installedApps = null
    this.#clipboardText = null
    this.#deviceInfo = await this.#post<DeviceInfo>('connect', { address: this.#address })
    await this.#enableStayAwakeDuringConnection().catch(() => undefined)
    return this.#deviceInfo
  }

  async disconnect() {
    const serial = this.#deviceInfo?.serial
    if (serial) {
      await this.#restoreScreenBlackout().catch(() => undefined)
      await this.#restoreStayAwakeAfterConnection().catch(() => undefined)
      await this.#post('disconnect', { serial }).catch(() => undefined)
    }
    this.#deviceInfo = null
    this.#installedApps = null
    this.#clipboardText = null
  }

  async screenshot(): Promise<DeviceScreenshot> {
    return retryDeviceOperation(() => this.#readScreenshot(), {
      label: 'screenshot',
      recoverAfterAttempt: DEVICE_READ_RECOVER_AFTER_ATTEMPT,
      recover: () => this.#recoverDeviceRead(),
    })
  }

  async getCurrentApp(): Promise<string> {
    return (await this.getDeviceState()).app
  }

  async getDeviceState(): Promise<DeviceState> {
    return retryDeviceOperation(() => this.#readDeviceState(), {
      label: 'device state',
      recoverAfterAttempt: DEVICE_READ_RECOVER_AFTER_ATTEMPT,
      recover: () => this.#recoverDeviceRead(),
    })
  }

  async getScreenTree() {
    return retryDeviceOperation(() => this.#readScreenTree(), {
      label: 'screen tree',
      maxAttempts: 2,
      recoverAfterAttempt: 1,
      recover: () => this.#recoverDeviceRead(),
    })
  }

  async getInputMethods(): Promise<string> {
    return this.#shellText(['ime', 'list', '-s'])
  }

  async getInstalledApps(): Promise<InstalledApp[]> {
    if (this.#installedApps) {
      return this.#installedApps
    }
    const output = await this.#shellText([
      'cmd',
      'package',
      'query-activities',
      '-a',
      'android.intent.action.MAIN',
      '-c',
      'android.intent.category.LAUNCHER',
    ])
    this.#installedApps = parseInstalledAppsFromPackageOutput(output)
    return this.#installedApps
  }

  async execute(action: AgentAction, options?: ExecuteActionOptions): Promise<string> {
    const signal = options?.signal
    throwIfAborted(signal)

    if (action.action === 'wait') {
      await delayWithAbort(action.ms, signal)
      return `Waited ${action.ms}ms.`
    }
    if (action.action === 'take_over') return action.message
    if (action.action === 'note') return action.message
    if (action.action === 'done') return action.summary || 'Task completed.'
    if (action.action === 'interact') {
      throw new DeviceBackendError(`Manual interaction required: ${action.message}`)
    }
    if (action.action === 'call_api') {
      throw new DeviceBackendError(`Unsupported call_api action: ${action.instruction}`)
    }

    if (action.action === 'set_clipboard') {
      this.#clipboardText = action.text
      const syncResult = await this.#shellText(['cmd', 'clipboard', 'set', action.text]).catch(
        (caught) => {
          if (isAbortError(caught)) throw caught
          return caught instanceof Error ? caught.message : String(caught)
        },
      )
      return this.#withActionSettle(
        [
          `Stored ${action.text.length} clipboard characters in WebDroid.`,
          syncResult ? `Device clipboard sync: ${syncResult.trim() || 'completed.'}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
        signal,
      )
    }

    if (action.action === 'paste' && this.#clipboardText) {
      const executed = await this.#pasteWebDroidClipboardText(this.#clipboardText, signal)
      return this.#withActionSettle([executed, 'Pasted WebDroid clipboard text.'].join('\n'), signal)
    }

    if (
      action.action === 'input_text' &&
      (action.clear || this.#preferAdbKeyboard || !isAndroidInputTextSafe(action.text))
    ) {
      const executed = await this.#inputTextWithAdbKeyboard(action.text, {
        clear: action.clear,
        signal,
      })
      return this.#withActionSettle(executed, signal)
    }

    await assertSensitiveActionConfirmed(action, options)
    throwIfAborted(signal)
    const installedApps =
      action.action === 'launch' ? await this.getInstalledApps().catch(() => []) : undefined
    const sequence = buildInputCommandSequence(action, this.#timing, installedApps)
    const executed: string[] = []
    for (const step of sequence) {
      await this.#executeCommandStep(step, signal)
      executed.push(isWaitStep(step) ? `wait ${step.waitMs}ms` : step.join(' '))
    }
    return this.#withActionSettle(executed.join('\n') || 'No device command required.', signal)
  }

  async runScript(script: DeviceScriptDefinition, input?: unknown): Promise<DeviceScriptResult> {
    const response = await this.#fetcher(SCRIPT_RUNNER_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serial: this.#requireSerial(), script, input }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const message = isRecord(payload) && typeof payload.summary === 'string'
        ? payload.summary
        : isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
          ? payload.error.message
          : `Script runner request failed: HTTP ${response.status}`
      throw new DeviceBackendError(message)
    }
    if (!isRecord(payload)) {
      return { success: false, summary: 'Script runner returned an invalid result.' }
    }
    return {
      success: payload.success !== false,
      summary: typeof payload.summary === 'string' ? payload.summary : 'Script completed.',
      ...(Array.isArray(payload.observations)
        ? { observations: payload.observations.filter((item): item is string => typeof item === 'string') }
        : {}),
      ...(isRecord(payload.suggestedAction)
        ? { suggestedAction: payload.suggestedAction as AgentAction }
        : {}),
    }
  }

  async installAdbKeyboard(apkBytes: Uint8Array): Promise<string> {
    if (apkBytes.byteLength === 0) {
      throw new DeviceBackendError('Downloaded ADB Keyboard APK is empty.')
    }
    const result = await this.#post<{ detail: string }>('push-install', {
      serial: this.#requireSerial(),
      remotePath: ADB_KEYBOARD_REMOTE_APK_PATH,
      base64: bytesToBase64(apkBytes),
    })
    this.#installedApps = null
    return result.detail || `Installed ${ADB_KEYBOARD_REMOTE_APK_PATH}.`
  }

  async enableAdbKeyboard(): Promise<string> {
    const keyboardIme = await this.#detectAdbKeyboardIme()
    const enable = await this.#shellText(['ime', 'enable', keyboardIme])
    const set = await this.#shellText(['ime', 'set', keyboardIme])
    this.#preferAdbKeyboard = true
    return [enable.trim(), set.trim()].filter(Boolean).join('\n') || `Enabled ${keyboardIme}`
  }

  async startScreenBlackout(): Promise<string> {
    if (this.#screenBlackoutRestoreSettings) {
      return 'Screen blackout is already active.'
    }
    const [brightness, brightnessMode] = await Promise.all([
      this.#shellText(buildReadScreenBrightnessCommand()).then(normalizeScreenSetting).catch(() => null),
      this.#shellText(buildReadScreenBrightnessModeCommand()).then(normalizeScreenSetting).catch(() => null),
    ])
    this.#screenBlackoutRestoreSettings = { brightness, brightnessMode }
    try {
      await this.#shellText(buildSetScreenBrightnessModeCommand(SCREEN_BRIGHTNESS_MODE_MANUAL_VALUE))
      await this.#shellText(buildSetScreenBrightnessCommand(SCREEN_BRIGHTNESS_BLACKOUT_VALUE))
      return 'Screen brightness set to 0 for automatic control.'
    } catch (caught) {
      await this.#restoreScreenBlackout().catch(() => undefined)
      throw caught
    }
  }

  async stopScreenBlackout(): Promise<string> {
    return this.#restoreScreenBlackout()
  }

  setPreferAdbKeyboard(value: boolean) {
    this.#preferAdbKeyboard = value
  }

  setTimingConfig(value: DeviceTimingConfig) {
    this.#timing = value
  }

  async #readScreenshot(): Promise<DeviceScreenshot> {
    const response = await this.#post<{ base64: string }>('screencap', { serial: this.#requireSerial() })
    const bytes = base64ToBytes(response.base64)
    const screen = parsePngSize(bytes)
    const dataUrl = bytesToDataUrl(bytes)
    const modelScreenshot: {
      modelDataUrl: string
      modelScreen: typeof screen
      modelGridDivisions?: number
    } = await preprocessScreenshotForModel({ dataUrl, screen }).catch(() => ({
      modelDataUrl: dataUrl,
      modelScreen: screen,
    }))
    return {
      bytes,
      dataUrl: modelScreenshot.modelDataUrl,
      screen,
      modelScreen: modelScreenshot.modelScreen,
      modelGridDivisions: modelScreenshot.modelGridDivisions,
    }
  }

  async #readDeviceState(): Promise<DeviceState> {
    const [windowOutput, keyboard] = await Promise.all([
      this.#shellText(['dumpsys', 'window']),
      this.#getCurrentInputMethod().catch(() => undefined),
    ])
    return { ...parseDeviceStateFromDumpsys(windowOutput), ...(keyboard ? { keyboard } : {}) }
  }

  async #readScreenTree() {
    await this.#shellText(buildDumpScreenTreeCommand())
    try {
      return parseUiAutomatorDumpXml(await this.#shellText(buildReadScreenTreeCommand()))
    } finally {
      await this.#shellText(buildRemoveScreenTreeCommand()).catch(() => undefined)
    }
  }

  async #recoverDeviceRead() {
    await delay(150)
    await this.#shellText(['echo', 'webdroid-device-read-recovery'])
  }

  async #enableStayAwakeDuringConnection() {
    const originalValue = await this.#shellText(buildReadStayAwakeSettingCommand())
      .then(normalizeStayAwakeSetting)
      .catch(() => null)
    await this.#shellText(buildEnableStayAwakeCommand())
    this.#stayAwakeRestoreValue = originalValue
    this.#stayAwakeEnabled = true
    await this.#shellBytes(buildWakeDeviceCommand()).catch(() => undefined)
  }

  async #restoreStayAwakeAfterConnection() {
    if (!this.#stayAwakeEnabled) return
    try {
      if (this.#stayAwakeRestoreValue) {
        await this.#shellText(buildRestoreStayAwakeSettingCommand(this.#stayAwakeRestoreValue))
        return
      }
      await this.#shellText(buildDisableStayAwakeCommand())
    } finally {
      this.#stayAwakeRestoreValue = null
      this.#stayAwakeEnabled = false
    }
  }

  async #restoreScreenBlackout() {
    const restoreSettings = this.#screenBlackoutRestoreSettings
    if (!restoreSettings) return 'Screen blackout is not active.'
    try {
      if (restoreSettings.brightness) {
        await this.#shellText(buildSetScreenBrightnessCommand(restoreSettings.brightness))
      } else {
        await this.#shellText(buildDeleteScreenBrightnessCommand())
      }
      if (restoreSettings.brightnessMode) {
        await this.#shellText(buildSetScreenBrightnessModeCommand(restoreSettings.brightnessMode))
      } else {
        await this.#shellText(buildDeleteScreenBrightnessModeCommand())
      }
      return 'Screen brightness restored.'
    } finally {
      this.#screenBlackoutRestoreSettings = null
    }
  }

  async #inputTextWithAdbKeyboard(text: string, options: { clear?: boolean; signal?: AbortSignal } = {}) {
    const signal = options.signal
    const keyboardIme = await this.#detectAdbKeyboardIme()
    const originalIme = await this.#getCurrentInputMethod()
    const executed: string[] = []
    try {
      await this.#shellText(['ime', 'enable', keyboardIme])
      executed.push(`ime enable ${keyboardIme}`)
      await this.#shellText(['ime', 'set', keyboardIme])
      executed.push(`ime set ${keyboardIme}`)
      await this.#sendAdbKeyboardText('')
      executed.push('am broadcast -a ADB_INPUT_B64 --es msg <empty>')
      await delayWithAbort(this.#timing.keyboardStepMs, signal)
      if (options.clear) {
        await this.#shellBytes(['am', 'broadcast', '-a', 'ADB_CLEAR_TEXT'])
        executed.push('am broadcast -a ADB_CLEAR_TEXT')
        await delayWithAbort(this.#timing.keyboardStepMs, signal)
      }
      const command = await this.#sendAdbKeyboardText(text)
      executed.push(command.join(' '))
      await delayWithAbort(this.#timing.keyboardStepMs, signal)
    } catch (caught) {
      if (isAbortError(caught)) throw caught
      throw new DeviceBackendError('ADB Keyboard or AutoGLM Keyboard did not accept the text broadcast.')
    } finally {
      if (originalIme && originalIme !== keyboardIme) {
        await this.#shellText(['ime', 'set', originalIme]).catch(() => undefined)
        await delay(this.#timing.keyboardStepMs)
      }
    }
    this.#preferAdbKeyboard = true
    return executed.join('\n')
  }

  async #pasteWebDroidClipboardText(text: string, signal?: AbortSignal) {
    if (this.#preferAdbKeyboard || !isAndroidInputTextSafe(text)) {
      try {
        return await this.#inputTextWithAdbKeyboard(text, { signal })
      } catch (caught) {
        if (isAbortError(caught)) throw caught
        await this.#executeCommandStep(['input', 'keyevent', 'KEYCODE_PASTE'], signal)
        return `input keyevent KEYCODE_PASTE\nADB Keyboard paste fallback failed: ${caught instanceof Error ? caught.message : String(caught)}`
      }
    }
    const sequence = buildInputCommandSequence({ action: 'input_text', text }, this.#timing)
    const executed: string[] = []
    for (const step of sequence) {
      await this.#executeCommandStep(step, signal)
      executed.push(isWaitStep(step) ? `wait ${step.waitMs}ms` : step.join(' '))
    }
    return executed.join('\n')
  }

  async #sendAdbKeyboardText(text: string) {
    const command = ['am', 'broadcast', '-a', 'ADB_INPUT_B64', '--es', 'msg', encodeAdbKeyboardText(text)]
    await this.#shellBytes(command)
    return command
  }

  async #detectAdbKeyboardIme() {
    const keyboardIme = findAdbKeyboardIme(await this.getInputMethods())
    if (!keyboardIme) {
      throw new DeviceBackendError('ADB Keyboard or AutoGLM Keyboard was not found.')
    }
    return keyboardIme
  }

  async #getCurrentInputMethod() {
    return (await this.#shellText(['settings', 'get', 'secure', 'default_input_method'])).trim()
  }

  async #executeCommandStep(step: DeviceCommandStep, signal?: AbortSignal) {
    throwIfAborted(signal)
    if (isWaitStep(step)) {
      await delayWithAbort(step.waitMs, signal)
      return
    }
    await this.#shellBytes(step)
  }

  async #withActionSettle(result: string, signal?: AbortSignal) {
    if (this.#timing.actionSettleMs <= 0) return result
    await delayWithAbort(this.#timing.actionSettleMs, signal)
    return [result, `wait ${this.#timing.actionSettleMs}ms`].filter(Boolean).join('\n')
  }

  async #shellText(command: readonly string[]) {
    return (await this.#post<{ output: string }>('shell', { serial: this.#requireSerial(), command })).output
  }

  async #shellBytes(command: readonly string[]) {
    await this.#post('shell', { serial: this.#requireSerial(), command })
  }

  async #post<T = unknown>(path: string, body: unknown): Promise<T> {
    const response = await this.#fetcher(`${this.#apiPrefix}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const message = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
        ? payload.error.message
        : `Local ADB bridge request failed: HTTP ${response.status}`
      throw new DeviceBackendError(message)
    }
    return payload as T
  }

  #requireSerial() {
    if (!this.#deviceInfo) {
      throw new DeviceBackendError('Connect a Wi-Fi ADB device first.')
    }
    return this.#deviceInfo.serial
  }
}

export function normalizeAdbAddress(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return '192.168.1.10:5555'
  if (/^\[?[a-zA-Z0-9:._-]+\]?:\d{1,5}$/.test(trimmed)) return trimmed
  return `${trimmed}:5555`
}

function isWaitStep(step: DeviceCommandStep): step is { waitMs: number } {
  return !Array.isArray(step)
}

function base64ToBytes(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

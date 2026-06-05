import type {
  DeviceBackend,
  DeviceInfo,
  DeviceScriptDefinition,
  DeviceScriptResult,
  DeviceScreenshot,
  DeviceState,
  DeviceTimingConfig,
  ExecuteActionOptions,
  InstalledApp,
} from './deviceTypes'
import { LazyWebAdbDeviceBackend } from './lazyWebAdbBackend'
import { LocalAdbDeviceBackend } from './localAdbBackend'

export type DeviceConnectionMode = 'usb' | 'wifi'

export class SwitchableDeviceBackend implements DeviceBackend {
  #mode: DeviceConnectionMode = 'usb'
  #usb = new LazyWebAdbDeviceBackend()
  #wifi = new LocalAdbDeviceBackend()
  #preferAdbKeyboard = false
  #timingConfig: DeviceTimingConfig | null = null

  setConnectionMode(mode: DeviceConnectionMode) {
    this.#mode = mode
  }

  setWifiAddress(address: string) {
    this.#wifi.setAddress(address)
  }

  async disconnectAll() {
    await Promise.all([this.#usb.disconnect(), this.#wifi.disconnect()])
  }

  connect(): Promise<DeviceInfo> {
    return this.#active.connect()
  }

  disconnect(): Promise<void> {
    return this.#active.disconnect()
  }

  screenshot(): Promise<DeviceScreenshot> {
    return this.#active.screenshot()
  }

  getCurrentApp(): Promise<string> {
    return this.#active.getCurrentApp()
  }

  getDeviceState(): Promise<DeviceState> {
    return this.#active.getDeviceState()
  }

  getScreenTree() {
    return this.#active.getScreenTree?.()
  }

  getInputMethods(): Promise<string> {
    return this.#active.getInputMethods?.() ?? Promise.resolve('')
  }

  getInstalledApps(): Promise<InstalledApp[]> {
    return this.#active.getInstalledApps?.() ?? Promise.resolve([])
  }

  installAdbKeyboard(apkBytes: Uint8Array): Promise<string> {
    const install = this.#active.installAdbKeyboard
    if (!install) {
      throw new Error('ADB Keyboard install is not supported by this connection mode.')
    }
    return install.call(this.#active, apkBytes)
  }

  enableAdbKeyboard(): Promise<string> {
    const enable = this.#active.enableAdbKeyboard
    if (!enable) {
      throw new Error('ADB Keyboard enable is not supported by this connection mode.')
    }
    return enable.call(this.#active)
  }

  startScreenBlackout(): Promise<string> {
    const start = this.#active.startScreenBlackout
    if (!start) {
      throw new Error('Screen blackout is not supported by this connection mode.')
    }
    return start.call(this.#active)
  }

  stopScreenBlackout(): Promise<string> {
    const stop = this.#active.stopScreenBlackout
    if (!stop) {
      throw new Error('Screen blackout is not supported by this connection mode.')
    }
    return stop.call(this.#active)
  }

  execute(action: Parameters<DeviceBackend['execute']>[0], options?: ExecuteActionOptions) {
    return options === undefined ? this.#active.execute(action) : this.#active.execute(action, options)
  }

  runScript(script: DeviceScriptDefinition, input?: unknown): Promise<DeviceScriptResult> {
    const active: DeviceBackend = this.#active
    const runScript = active.runScript
    if (!runScript) {
      throw new Error('Script execution requires the local ADB backend. Connect with Wi-Fi mode.')
    }
    return runScript.call(active, script, input)
  }

  setPreferAdbKeyboard(value: boolean) {
    this.#preferAdbKeyboard = value
    this.#usb.setPreferAdbKeyboard(value)
    this.#wifi.setPreferAdbKeyboard(value)
  }

  setTimingConfig(value: DeviceTimingConfig) {
    this.#timingConfig = value
    this.#usb.setTimingConfig(value)
    this.#wifi.setTimingConfig(value)
  }

  get #active() {
    const backend = this.#mode === 'wifi' ? this.#wifi : this.#usb
    backend.setPreferAdbKeyboard(this.#preferAdbKeyboard)
    if (this.#timingConfig) {
      backend.setTimingConfig(this.#timingConfig)
    }
    return backend
  }
}

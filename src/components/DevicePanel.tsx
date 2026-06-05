import {
  Cable,
  Camera,
  Wifi,
  Usb,
  Unplug,
} from 'lucide-react'
import type { AppCopy } from '../lib/appCopy'
import type { DeviceControlActions, DeviceControlState } from '../lib/deviceControlTypes'
import type { DeviceConnectionMode } from '../lib/settings'
import { formatCurrentAppLabel } from './deviceDisplay'

export type DevicePanelProps = {
  copy: AppCopy
  connectionMode: DeviceConnectionMode
  onConnectionModeChange: (value: DeviceConnectionMode) => void
  onWifiAdbAddressChange: (value: string) => void
  state: DeviceControlState
  actions: DeviceControlActions
  sectionId?: string
  wifiAdbAddress: string
}

export function DevicePanel({
  actions,
  connectionMode,
  copy,
  onConnectionModeChange,
  onWifiAdbAddressChange,
  sectionId,
  state,
  wifiAdbAddress,
}: DevicePanelProps) {
  const {
    busyTask,
    connected,
    deviceInfo,
    deviceState,
    currentApp,
  } = state
  const {
    onCaptureScreen,
    onConnectDevice,
    onDisconnectDevice,
  } = actions
  const isBusy = Boolean(busyTask)
  const currentAppLabel = formatCurrentAppLabel(currentApp, copy)

  return (
    <section className="config-panel-group" id={sectionId} aria-label={copy.device}>
      <div className="panel-title">
        <Usb size={18} />
        <h2>{copy.device}</h2>
      </div>
      <div className="device-box">
        <span>{deviceInfo?.name || copy.noDevice}</span>
        {connected && deviceInfo ? (
          <details className="device-details">
            <summary>{copy.deviceDetails}</summary>
            <small>{copy.serial}: {deviceInfo.serial}</small>
            <small>{copy.currentApp}: {currentAppLabel}</small>
            {deviceState.packageName ? (
              <small>{copy.package}: {deviceState.packageName}</small>
            ) : null}
            {deviceState.activity ? <small>{copy.activity}: {deviceState.activity}</small> : null}
            {deviceState.keyboard ? <small>{copy.keyboard}: {deviceState.keyboard}</small> : null}
          </details>
        ) : (
          <>
            <small>
              {connectionMode === 'wifi' ? copy.wifiAdbRequired : copy.usbDebuggingRequired}
            </small>
            <small>{copy.currentApp}: {currentAppLabel}</small>
          </>
        )}
      </div>
      <div className="device-connection-mode" role="group" aria-label={copy.connectionMode}>
        <button
          type="button"
          className={connectionMode === 'usb' ? 'selected' : undefined}
          onClick={() => onConnectionModeChange('usb')}
          disabled={isBusy || connected}
        >
          <Usb size={15} />
          {copy.usbConnection}
        </button>
        <button
          type="button"
          className={connectionMode === 'wifi' ? 'selected' : undefined}
          onClick={() => onConnectionModeChange('wifi')}
          disabled={isBusy || connected}
        >
          <Wifi size={15} />
          {copy.wifiConnection}
        </button>
      </div>
      {connectionMode === 'wifi' ? (
        <label className="device-wifi-field">
          <span>{copy.wifiAdbAddress}</span>
          <input
            type="text"
            value={wifiAdbAddress}
            onChange={(event) => onWifiAdbAddressChange(event.target.value)}
            placeholder="192.168.1.10:5555"
            disabled={isBusy || connected}
          />
        </label>
      ) : null}
      <div className="button-row">
        <button
          type="button"
          onClick={onConnectDevice}
          disabled={isBusy || connected}
        >
          {connectionMode === 'wifi' ? <Wifi size={16} /> : <Cable size={16} />}
          {connectionMode === 'wifi' ? copy.connectWifi : copy.connectUsb}
        </button>
        <button type="button" onClick={onDisconnectDevice} disabled={isBusy || !connected}>
          <Unplug size={16} />
          {copy.disconnect}
        </button>
      </div>
      <button
        type="button"
        className="wide"
        onClick={onCaptureScreen}
        disabled={isBusy || !connected}
      >
        <Camera size={16} />
        {copy.capture}
      </button>
    </section>
  )
}

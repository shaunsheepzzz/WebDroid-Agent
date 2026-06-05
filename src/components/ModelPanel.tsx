import { useId, useState } from 'react'
import { Bot, Eye, EyeOff } from 'lucide-react'
import type { AppCopy } from '../lib/appCopy'
import type { ActionProtocol } from '../lib/actionProtocol'
import type { ModelConfig } from '../lib/openAiTypes'
import type { ExecutionMode } from '../lib/settings'

export type ModelPanelProps = {
  actionProtocol: ActionProtocol
  copy: AppCopy
  executionMode: ExecutionMode
  modelConfig: ModelConfig
  onActionProtocolChange: (value: ActionProtocol) => void
  onExecutionModeChange: (value: ExecutionMode) => void
  onModelConfigChange: <Key extends keyof ModelConfig>(key: Key, value: ModelConfig[Key]) => void
  onStreamResponsesChange: (value: boolean) => void
  streamResponses: boolean
}

export function ModelPanel({
  actionProtocol,
  copy,
  executionMode,
  modelConfig,
  onActionProtocolChange,
  onExecutionModeChange,
  onModelConfigChange,
  onStreamResponsesChange,
  streamResponses,
}: ModelPanelProps) {
  const apiKeyInputId = useId()
  const [apiKeyVisible, setApiKeyVisible] = useState(false)
  const apiKeyVisibilityLabel = apiKeyVisible ? copy.hideApiKey : copy.showApiKey

  return (
    <>
      <div className="panel-title">
        <Bot size={18} />
        <h2>{copy.model}</h2>
      </div>
      <div className="model-box">
        <span>{modelConfig.model || copy.noModel}</span>
        <details className="model-details">
          <summary>{copy.modelSettings}</summary>
          <label>
            {copy.baseUrl}
            <input
              value={modelConfig.baseUrl}
              onChange={(event) => onModelConfigChange('baseUrl', event.target.value)}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <div className="api-key-setting">
            <label htmlFor={apiKeyInputId}>{copy.apiKey}</label>
            <div className="api-key-field">
              <input
                id={apiKeyInputId}
                value={modelConfig.apiKey}
                onChange={(event) => onModelConfigChange('apiKey', event.target.value)}
                placeholder="sk-..."
                type={apiKeyVisible ? 'text' : 'password'}
              />
              <button
                type="button"
                className="api-key-visibility-button"
                aria-label={apiKeyVisibilityLabel}
                title={apiKeyVisibilityLabel}
                onClick={() => setApiKeyVisible((current) => !current)}
              >
                {apiKeyVisible ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>
          <label>
            {copy.model}
            <input
              value={modelConfig.model}
              onChange={(event) => onModelConfigChange('model', event.target.value)}
              placeholder="vision-model"
            />
          </label>
          <label>
            {copy.reasoningEffort}
            <select
              value={modelConfig.reasoningEffort ?? ''}
              onChange={(event) =>
                onModelConfigChange(
                  'reasoningEffort',
                  event.target.value
                    ? (event.target.value as ModelConfig['reasoningEffort'])
                    : undefined,
                )
              }
            >
              <option value="">{copy.reasoningEffortDefault}</option>
              <option value="none">{copy.reasoningEffortNone}</option>
              <option value="minimal">{copy.reasoningEffortMinimal}</option>
              <option value="low">{copy.reasoningEffortLow}</option>
              <option value="medium">{copy.reasoningEffortMedium}</option>
              <option value="high">{copy.reasoningEffortHigh}</option>
              <option value="xhigh">{copy.reasoningEffortXHigh}</option>
            </select>
          </label>
          <label>
            {copy.actionProtocol}
            <select
              value={actionProtocol}
              onChange={(event) => onActionProtocolChange(event.target.value as ActionProtocol)}
            >
              <option value="webdroid_json">{copy.actionProtocolWebDroidJson}</option>
              <option value="open_autoglm_function">
                {copy.actionProtocolOpenAutoGlm}
              </option>
              <option value="mobilerun_xml">{copy.actionProtocolMobilerunXml}</option>
            </select>
          </label>
          <label>
            {copy.executionMode}
            <select
              value={executionMode}
              onChange={(event) => onExecutionModeChange(event.target.value as ExecutionMode)}
            >
              <option value="auto">{copy.executionModeAuto}</option>
              <option value="vision_model">{copy.executionModeVision}</option>
              <option value="python_script">{copy.executionModePython}</option>
              <option value="js_script">{copy.executionModeJavascript}</option>
            </select>
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={streamResponses}
              onChange={(event) => onStreamResponsesChange(event.target.checked)}
            />
            <span>{copy.streamModelResponses}</span>
          </label>
        </details>
      </div>
    </>
  )
}

import { describe, expect, it } from 'vitest'
import {
  createDefaultScriptDefinitions,
  customToolDescriptors,
  loadCustomToolDefinitions,
  loadSecretRecords,
  loadScriptDefinitions,
  normalizeCustomToolDefinitions,
  normalizeScriptDefinitions,
  normalizeSecretRecords,
  resolveCustomTool,
  resolveScriptDefinition,
  resolveSecretValue,
  scriptDescriptors,
  secretDescriptors,
} from './agentResources'

function memoryStorage(initial: Record<string, string>) {
  return {
    getItem: (key: string) => initial[key] ?? null,
    setItem: () => undefined,
  }
}

describe('agent resources', () => {
  it('normalizes secrets and exposes prompt-safe descriptors', () => {
    const records = normalizeSecretRecords([
      { id: 'gmail_password', label: 'Gmail password', value: 'secret' },
      { id: 'bad id', label: 'Bad', value: 'skip' },
      { id: 'empty_secret', label: 'Empty', value: '' },
    ])

    expect(records).toEqual([
      { id: 'gmail_password', label: 'Gmail password', value: 'secret' },
    ])
    expect(secretDescriptors(records)).toEqual([
      { id: 'gmail_password', label: 'Gmail password' },
    ])
    expect(resolveSecretValue(records, 'gmail_password')).toBe('secret')
  })

  it('normalizes configured custom tools', () => {
    const tools = normalizeCustomToolDefinitions([
      {
        name: 'lookup_order',
        description: 'Lookup a local fixture.',
        result: 'Order is ready.',
      },
      {
        name: 'bad tool',
        description: 'Invalid name.',
        result: 'skip',
      },
    ])

    expect(customToolDescriptors(tools)).toEqual([
      { name: 'lookup_order', description: 'Lookup a local fixture.' },
    ])
    expect(resolveCustomTool(tools, 'lookup_order')?.result).toBe('Order is ready.')
  })

  it('falls back to empty editable resources when stored JSON is invalid', () => {
    const storage = memoryStorage({
      'webdroid-agent-secrets': '{bad json',
      'webdroid-agent-custom-tools': '{bad json',
      'webdroid-agent-scripts': '{bad json',
    })

    expect(loadSecretRecords(storage)).toEqual([])
    expect(loadCustomToolDefinitions(storage)).toEqual([])
    expect(loadScriptDefinitions(storage)).toEqual([])
  })

  it('provides a default Douyin Lite launch script for first-time setup', () => {
    const scripts = loadScriptDefinitions(memoryStorage({}))

    expect(scripts).toEqual(createDefaultScriptDefinitions())
    expect(resolveScriptDefinition(scripts, 'open_douyin_lite')).toEqual(
      expect.objectContaining({
        id: 'open_douyin_lite',
        language: 'javascript',
        enabled: true,
      }),
    )
  })

  it('normalizes named scripts and exposes prompt-safe descriptors', () => {
    const scripts = normalizeScriptDefinitions([
      {
        id: 'open_app',
        label: 'Open app',
        language: 'js',
        description: 'Launch by package.',
        inputSchema: { type: 'object' },
        code: 'async function main() { return { success: true } }',
      },
      {
        id: 'tap_demo',
        label: 'Tap demo',
        language: 'py',
        description: 'Tap a fixed point.',
        code: 'def main(device, input):\n    return {"success": True}',
        enabled: false,
      },
      {
        id: 'bad id',
        label: 'Bad',
        language: 'javascript',
        description: 'Invalid name.',
        code: 'skip',
      },
    ])

    expect(scripts).toEqual([
      {
        id: 'open_app',
        label: 'Open app',
        language: 'javascript',
        description: 'Launch by package.',
        inputSchema: { type: 'object' },
        code: 'async function main() { return { success: true } }',
        enabled: true,
      },
      {
        id: 'tap_demo',
        label: 'Tap demo',
        language: 'python',
        description: 'Tap a fixed point.',
        code: 'def main(device, input):\n    return {"success": True}',
        enabled: false,
      },
    ])
    expect(scriptDescriptors(scripts)).toEqual([
      {
        id: 'open_app',
        label: 'Open app',
        language: 'javascript',
        description: 'Launch by package.',
        inputSchema: { type: 'object' },
        enabled: true,
      },
    ])
    expect(scriptDescriptors(scripts)[0]).not.toHaveProperty('code')
    expect(resolveScriptDefinition(scripts, 'tap_demo')).toBeUndefined()
  })
})

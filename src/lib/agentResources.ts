export type AgentResourceStorage = Pick<Storage, 'getItem' | 'setItem'>

export type SecretRecord = {
  id: string
  label: string
  value: string
}

export type SecretDescriptor = Omit<SecretRecord, 'value'>

export type CustomToolDefinition = {
  name: string
  description: string
  result: string
}

export type CustomToolDescriptor = Omit<CustomToolDefinition, 'result'>

export type ScriptLanguage = 'javascript' | 'python'

export type ScriptDefinition = {
  id: string
  label: string
  language: ScriptLanguage
  description: string
  inputSchema?: Record<string, unknown>
  code: string
  enabled: boolean
}

export type ScriptDescriptor = Omit<ScriptDefinition, 'code'>

const SECRETS_KEY = 'webdroid-agent-secrets'
const CUSTOM_TOOLS_KEY = 'webdroid-agent-custom-tools'
const SCRIPTS_KEY = 'webdroid-agent-scripts'

export function loadSecretRecords(storage: AgentResourceStorage = localStorage) {
  try {
    return parseSecretRecordsJson(storage.getItem(SECRETS_KEY) ?? '[]')
  } catch {
    return []
  }
}

export function saveSecretRecords(
  records: readonly SecretRecord[],
  storage: AgentResourceStorage = localStorage,
) {
  storage.setItem(SECRETS_KEY, serializeSecretRecords(records))
}

export function serializeSecretRecords(records: readonly SecretRecord[]) {
  return JSON.stringify(normalizeSecretRecords(records), null, 2)
}

export function parseSecretRecordsJson(raw: string) {
  return normalizeSecretRecords(JSON.parse(raw))
}

export function normalizeSecretRecords(value: unknown): SecretRecord[] {
  if (!Array.isArray(value)) {
    return []
  }

  const records: SecretRecord[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const id = readIdentifier(item.id)
    const label = readText(item.label) || id
    const secretValue = typeof item.value === 'string' ? item.value : ''
    if (!id || seen.has(id) || !secretValue) {
      continue
    }
    seen.add(id)
    records.push({ id, label, value: secretValue })
  }
  return records
}

export function secretDescriptors(records: readonly SecretRecord[]): SecretDescriptor[] {
  return records.map(({ id, label }) => ({ id, label }))
}

export function resolveSecretValue(records: readonly SecretRecord[], secretId: string) {
  return records.find((record) => record.id === secretId)?.value
}

export function loadCustomToolDefinitions(storage: AgentResourceStorage = localStorage) {
  try {
    return parseCustomToolDefinitionsJson(storage.getItem(CUSTOM_TOOLS_KEY) ?? '[]')
  } catch {
    return []
  }
}

export function saveCustomToolDefinitions(
  definitions: readonly CustomToolDefinition[],
  storage: AgentResourceStorage = localStorage,
) {
  storage.setItem(CUSTOM_TOOLS_KEY, serializeCustomToolDefinitions(definitions))
}

export function serializeCustomToolDefinitions(definitions: readonly CustomToolDefinition[]) {
  return JSON.stringify(normalizeCustomToolDefinitions(definitions), null, 2)
}

export function parseCustomToolDefinitionsJson(raw: string) {
  return normalizeCustomToolDefinitions(JSON.parse(raw))
}

export function normalizeCustomToolDefinitions(value: unknown): CustomToolDefinition[] {
  if (!Array.isArray(value)) {
    return []
  }

  const definitions: CustomToolDefinition[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const name = readIdentifier(item.name)
    const description = readText(item.description)
    const result = readText(item.result)
    if (!name || !description || !result || seen.has(name)) {
      continue
    }
    seen.add(name)
    definitions.push({ name, description, result })
  }
  return definitions
}

export function customToolDescriptors(
  definitions: readonly CustomToolDefinition[],
): CustomToolDescriptor[] {
  return definitions.map(({ name, description }) => ({ name, description }))
}

export function resolveCustomTool(
  definitions: readonly CustomToolDefinition[],
  name: string,
) {
  return definitions.find((definition) => definition.name === name)
}

export function loadScriptDefinitions(storage: AgentResourceStorage = localStorage) {
  try {
    const stored = storage.getItem(SCRIPTS_KEY)
    return stored === null ? createDefaultScriptDefinitions() : parseScriptDefinitionsJson(stored)
  } catch {
    return []
  }
}

export function createDefaultScriptDefinitions(): ScriptDefinition[] {
  return [
    {
      id: 'open_douyin_lite',
      label: 'Open Douyin Lite',
      language: 'javascript',
      description: 'Launch Douyin Lite by Android package name, then wait for the first screen.',
      inputSchema: {
        type: 'object',
        properties: {
          packageName: {
            type: 'string',
            default: 'com.ss.android.ugc.aweme.lite',
          },
        },
      },
      code: [
        'async function main(device, input) {',
        "  const packageName = input?.packageName || 'com.ss.android.ugc.aweme.lite'",
        '  await device.launchPackage(packageName)',
        '  await device.wait(3000)',
        "  return { success: true, summary: 'Douyin Lite launched.', observations: [packageName] }",
        '}',
      ].join('\n'),
      enabled: true,
    },
  ]
}

export function saveScriptDefinitions(
  definitions: readonly ScriptDefinition[],
  storage: AgentResourceStorage = localStorage,
) {
  storage.setItem(SCRIPTS_KEY, serializeScriptDefinitions(definitions))
}

export function serializeScriptDefinitions(definitions: readonly ScriptDefinition[]) {
  return JSON.stringify(normalizeScriptDefinitions(definitions), null, 2)
}

export function parseScriptDefinitionsJson(raw: string) {
  return normalizeScriptDefinitions(JSON.parse(raw))
}

export function normalizeScriptDefinitions(value: unknown): ScriptDefinition[] {
  if (!Array.isArray(value)) {
    return []
  }

  const definitions: ScriptDefinition[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    const id = readIdentifier(item.id)
    const label = readText(item.label) || id
    const language = readScriptLanguage(item.language)
    const description = readText(item.description)
    const code = typeof item.code === 'string' ? item.code : ''
    const enabled = typeof item.enabled === 'boolean' ? item.enabled : true
    const inputSchema = isRecord(item.inputSchema) ? item.inputSchema : undefined
    if (!id || !label || !language || !description || !code || seen.has(id)) {
      continue
    }
    seen.add(id)
    definitions.push({
      id,
      label,
      language,
      description,
      ...(inputSchema ? { inputSchema } : {}),
      code,
      enabled,
    })
  }
  return definitions
}

export function scriptDescriptors(definitions: readonly ScriptDefinition[]): ScriptDescriptor[] {
  return definitions
    .filter((definition) => definition.enabled)
    .map(({ code: _code, ...definition }) => definition)
}

export function resolveScriptDefinition(
  definitions: readonly ScriptDefinition[],
  scriptId: string,
) {
  return definitions.find((definition) => definition.id === scriptId && definition.enabled)
}

function readIdentifier(value: unknown) {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(trimmed) ? trimmed : ''
}

function readText(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function readScriptLanguage(value: unknown): ScriptLanguage | '' {
  if (value === 'javascript' || value === 'js') {
    return 'javascript'
  }
  if (value === 'python' || value === 'py') {
    return 'python'
  }
  return ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

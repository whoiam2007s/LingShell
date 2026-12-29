// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, waitFor } from '@testing-library/react'
import type { ExternalPlatformInfo } from '@lingshell/shared'

const { platforms } = vi.hoisted(() => ({ platforms: vi.fn() }))

vi.mock('../../../client/index.js', () => ({
  client: {
    external: { platforms, saveConfig: vi.fn(), refreshModels: vi.fn(), clearCache: vi.fn() },
    system: { pickFile: vi.fn(), pickDirectory: vi.fn() },
    fs: { openLocal: vi.fn() },
  },
}))
vi.mock('../../clients/index.js', () => ({ emitExternalPlatformsChanged: vi.fn() }))

import { ExternalClientsSettings } from './ExternalClientsSettings.js'

const info = (id: 'claude' | 'codex', label: string): ExternalPlatformInfo => ({
  id,
  label,
  dataDir: `C:/data/${id}`,
  dataDirExists: true,
  cli: { found: true, path: `C:/bin/${id}.exe`, version: '1.2.3' },
  modelsAvailable: true,
  models: [{ id: 'm1', label: 'Model 1' }],
  permissions: [],
  capabilities: { send: true, resume: true, setModel: true, setPermissionMode: true, setReasoningEffort: true, interactions: true, modelsList: true },
  config: {},
  control: {},
})

describe('ExternalClientsSettings 页签', () => {
  beforeEach(() => {
    platforms.mockReset()
    platforms.mockResolvedValue([info('claude', 'Claude Code'), info('codex', 'Codex')])
  })

  it('按平台用页签切换，只渲染当前平台设置，不再纵向堆叠', async () => {
    const { container } = render(<ExternalClientsSettings />)
    await waitFor(() => expect(container.querySelectorAll('[data-client-tab]')).toHaveLength(2))
    await waitFor(() => expect(container.querySelector('[data-client-tab="claude"]')?.getAttribute('aria-selected')).toBe('true'))
    expect(container.textContent).toContain('C:/data/claude')
    expect(container.textContent).not.toContain('C:/data/codex')
    fireEvent.click(container.querySelector('[data-client-tab="codex"]')!)
    await waitFor(() => expect(container.querySelector('[data-client-tab="codex"]')?.getAttribute('aria-selected')).toBe('true'))
    expect(container.textContent).toContain('C:/data/codex')
    expect(container.textContent).not.toContain('C:/data/claude')
  })
})

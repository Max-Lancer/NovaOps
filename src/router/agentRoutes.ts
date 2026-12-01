export const AGENT_WORKSPACE = '/agent'
export const AGENT_CHAT = '/agent/chat'
export const AGENT_CONSOLE = '/agent/console'
export const AGENT_TASKS = '/agent/tasks'

export const isAgentPath = (path: string) =>
  path === AGENT_WORKSPACE || path === AGENT_CHAT || path === AGENT_CONSOLE || path === AGENT_TASKS

/**
 * Standalone MCP tool-group registry for @calibrate-ds/dna.
 * Tool groups are `{ name, register(server, getContext) }` objects registered
 * onto the McpServer at startup in `mcp/server.mjs`.
 *
 * MCPContext is intentionally minimal: it only carries the project root
 * directory that check, resolve, similar, doctor, and start-preview run against.
 */

/**
 * @typedef {Object} MCPContext
 * @property {string} root - absolute path to the project being checked
 */

/**
 * @typedef {Object} MCPToolGroup
 * @property {string} name
 * @property {(server: import('@modelcontextprotocol/sdk/server/mcp.js').McpServer, getContext: () => Promise<MCPContext>) => void} register
 */

/** @type {MCPToolGroup[]} */
const groups = []

/** @param {MCPToolGroup} group */
export function registerMCPToolGroup(group) {
  groups.push(group)
}

/** @returns {MCPToolGroup[]} */
export function getAllToolGroups() {
  return groups
}

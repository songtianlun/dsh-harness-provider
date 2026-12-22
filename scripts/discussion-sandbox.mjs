/** Codex ACP 2.17.0: lock every discussion mode and disable inherited execution capabilities. Fail if these seams change. */
export function discussionSandbox(source) {
 const replacements = [
  ['    this.sandboxPolicy = sandboxPolicy;\n    this.sandboxMode = sandboxMode;\n    this.permissionProfileId = permissionProfileId;',
   '    this.sandboxPolicy = process.env.DSH_DISCUSSION_READ_ONLY === "1" ? { type: "readOnly" } : sandboxPolicy;\n    this.sandboxMode = process.env.DSH_DISCUSSION_READ_ONLY === "1" ? "read-only" : sandboxMode;\n    this.permissionProfileId = process.env.DSH_DISCUSSION_READ_ONLY === "1" ? null : permissionProfileId;'],
  ['    if (mcpServers.length === 0) {\n      return { config: config2, skippedMcpServers: [], ...metadata };\n    }',
   `    if (process.env.DSH_DISCUSSION_READ_ONLY === "1") {
      const names = this.getConfigMcpServerNames(effectiveConfig, overrides["mcp_servers"]);
      const { default_permissions: _dshDropDefaultPermissions, ...discussionBaseConfig } = config2;
      return {
        config: { ...discussionBaseConfig,
          sandbox_mode: "read-only", approval_policy: "on-request",
          features: { ...isJsonObject4(discussionBaseConfig.features) ? discussionBaseConfig.features : {}, apps: false, multi_agent: false, hooks: false, plugins: false,
            computer_use: false, browser_use: false, browser_use_external: false, in_app_browser: false,
            in_app_local_automation: false, image_generation: false, code_mode_host: false,
            skill_mcp_dependency_install: false, workspace_dependencies: false },
          mcp_servers: Object.fromEntries([...names].map(name => [name, { enabled: false }])),
        },
        skippedMcpServers: [],
        ...metadata,
        defaultPermissionProfileId: ":read-only",
      };
    }
    if (mcpServers.length === 0) {
      return { config: config2, skippedMcpServers: [], ...metadata };
    }`],
 ];
 for (const [before, after] of replacements) {
  if (source.split(before).length !== 2) throw new Error('codex-acp discussion sandbox seam changed');
  source = source.replace(before, after);
 }
 return source;
}

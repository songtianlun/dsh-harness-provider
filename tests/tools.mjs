// Newer hosts require a native tool registry (0.3.0+) or executor (0.2.x) in test compositions; older hosts own native execution inside Tools.
import Tools from '@deepseek-ai/dsh-tools';

const plugin = mod => mod.default ?? { name: mod.name, apply: mod.apply, inject: mod.inject, Config: mod.Config };

export default {
  name: 'harness-test-tools',
  async apply(ctx) {
    await ctx.plugin(Tools);
    try {
      await ctx.plugin(plugin(await import('@deepseek-ai/dsh-tool-registry-native')));
      return;
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    }
    if (typeof Tools.prototype.setExecutor === 'function') await ctx.plugin(plugin(await import('@deepseek-ai/dsh-tool-executor-native')));
  },
};

/** Execute one capability through either host generation's tool dispatcher. */
export async function executeTool(tools, input) {
  if (typeof Tools.prototype.setExecutor !== 'function') return tools.execute(input);
  const { callId, name, arguments: args, ...context } = input;
  const batch = await tools.execute({ ...context, calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }] });
  return batch.results[0].result;
}

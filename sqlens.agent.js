/**
 * Sqlens 的 magpie agent 描述符。
 *
 * magpie 在 Agents 页面读取该描述符，允许用户为 Sqlens 选择默认模型并
 * 勾选可见模型；结果写入 agent.json，daemon 只读取这份配置，不接触
 * magpie 的全局设置。该文件在 magpie 的受限运行时执行，因此只使用纯
 * ESM，不引用 Node API，也不做任何文件读写。
 */

const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4IiB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCI+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIHJ4PSIzMCIgZmlsbD0iIzFmMjQzMCIvPjxnIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2U4ZWFmMiIgc3Ryb2tlLXdpZHRoPSI1IiBzdHJva2UtbGluZWNhcD0icm91bmQiPjxlbGxpcHNlIGN4PSI1NCIgY3k9IjM4IiByeD0iMjUiIHJ5PSIxMCIvPjxwYXRoIGQ9Ik0yOSAzOHYyMmMwIDUuNSAxMS4yIDEwIDI1IDEwczI1LTQuNSAyNS0xMFYzOCIvPjxwYXRoIGQ9Ik0yOSA2MHYyMmMwIDUuNSAxMS4yIDEwIDI1IDEwIDQuNCAwIDguNS0uNCAxMi0xLjIiLz48L2c+PGcgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjOGI5YmZmIiBzdHJva2Utd2lkdGg9IjYiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTgwIDQ0bDEwLTE0IDEwIDE0Ii8+PHBhdGggZD0iTTkwIDMwdjI2Ii8+PHBhdGggZD0iTTc4IDc0bDE0IDguNUw3OCA5MSIvPjxwYXRoIGQ9Ik05NCA5NWgxMyIvPjwvZz48L3N2Zz4=';

/**
 * Sqlens agent 描述符。
 *
 * dir 声明插件配置目录，config 指向 magpie 写入的连接配置；daemon 启动时
 * 会提前创建该目录并收紧权限，保证首次配置模型前目录已存在。
 */
export const agent = {
  id: 'sqlens',
  name: 'Sqlens AI',
  icon: ICON,
  dir: '~/.config/magpie/sqlens-page',
  config: '~/.config/magpie/sqlens-page/agent.json',
  format: 'json',
  model: 'defaultModel',
  ua: ['magpie-sqlens'],
  notice: '在 Agents 页面选择默认模型并配置可见模型；保存后重新打开对话栏即可生效。',
};

/**
 * 生成 Sqlens 使用的网关连接配置。
 *
 * magpie 把当前 agent 的网关地址、密钥与已选模型传入；这里只做字段裁剪，
 * 避免把无关字段写进 agent.json。
 */
export function connect({ gateway, models }) {
  if (!gateway?.v1 || !gateway?.key) {
    throw new Error('Configure a Magpie gateway first.');
  }
  return {
    version: 1,
    baseURL: gateway.v1,
    gatewayKey: gateway.key,
    models: (models || []).map(model => ({
      id: model.id,
      name: model.name || model.id,
      context: model.context || 0,
      output: model.output || 0,
      images: Boolean(model.images),
      efforts: Array.isArray(model.efforts) ? model.efforts : [],
    })),
  };
}

export default { agent, connect };

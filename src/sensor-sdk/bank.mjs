// Isolated host registries. Definitions are data. Implementations are trusted host code.
export function createRegistry() {
  const tables = new Map();
  const api = {};
  for (const type of ['protocol', 'category', 'driver', 'endpoint', 'view', 'device']) {
    const table = new Map();
    tables.set(type, table);
    const key = type[0].toUpperCase() + type.slice(1);
    api['register' + key] = (id, entry) => {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id))
        throw Error('无效注册 ID');
      if (table.has(id)) throw Error('重复注册 ' + type + ' ' + id);
      if (!entry) throw Error('缺少实现 ' + id);
      if (type === 'driver' && typeof entry !== 'function') throw Error('驱动必须提供工厂');
      if (type === 'endpoint' && typeof entry !== 'function') throw Error('引脚端点必须提供工厂');
      if (type === 'protocol' && (typeof entry.decode !== 'function' || !entry.fields || !entry.ports))
        throw Error('协议接口不完整');
      if (type === 'category' && (!Array.isArray(entry.ports) || !entry.view))
        throw Error('类型缺少端口或视图');
      if (type === 'view' && typeof entry.plan !== 'function') throw Error('视图缺少放置策略');
      if (type === 'device' && entry.id !== id) throw Error('器件 ID 不符');
      table.set(id, type === 'device' ? JSON.parse(JSON.stringify(entry)) : entry);
      return api;
    };
  }
  return Object.freeze(
    Object.assign(api, {
      list(type) {
        return [...tables.get(type).keys()];
      },
      get(type, id) {
        const value = tables.get(type)?.get(id);
        if (!value) throw Error('未注册 ' + type + ' ' + id);
        return type === 'device' ? JSON.parse(JSON.stringify(value)) : value;
      },
      entries(type) {
        return api.list(type).map((id) => [id, api.get(type, id)]);
      },
    }),
  );
}

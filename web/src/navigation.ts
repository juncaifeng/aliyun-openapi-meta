import type { TabKey } from './context/ConsoleContext';

export const NAV_ITEMS: { key: TabKey; label: string; icon: string; sub: string }[] = [
  { key: 'overview', label: '服务概览', icon: 'dashboard', sub: '查看工具调用、客户端接入和会话状态' },
  { key: 'profiles', label: '配置档与工具', icon: 'layers', sub: '管理 API 白名单，预览客户端可用的工具' },
  { key: 'credentials', label: '凭证管理', icon: 'key', sub: '管理云凭证，验证连接并查看绑定的配置档' },
  { key: 'observability', label: '调用观测', icon: 'activity', sub: '筛选实时调用，查看耗时和错误详情' },
  { key: 'settings', label: '系统设置', icon: 'settings', sub: '管理访问鉴权、Host 白名单和日志存储' },
];

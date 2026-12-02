/**
 * dsh-diary - 小工具
 */
import { randomUUID } from 'node:crypto';

export function textOf(content) {
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('\n');
}

/**
 * 构造一条「上下文注入」用户消息。
 *
 * 关键点：source.kind 不是 'user'，所以宿主 UI 会把它渲染成一行可折叠的上下文注入
 * （source.form='notice' 时还会显示 summary 那一行），而不是用户发言。
 * 这样它既能让模型看到，又不会污染对话记录，也不会改动系统提示前缀（缓存安全）。
 */
export function contextMessage(kind, form, summary, text) {
  return {
    id: `dsh-diary-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind, form, summary },
  };
}

export function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

export function safeJson(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function shortPath(path, size = 48) {
  const text = String(path ?? '');
  if (text.length <= size) return text;
  return `…${text.slice(-(size - 1))}`;
}

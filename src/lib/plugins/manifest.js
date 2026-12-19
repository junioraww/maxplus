const KNOWN_PERMISSIONS = new Set([
  'ui:mount',
  'ui:style',
  'ui:portal',
  'stores:read',
  'stores:write',
  'api:call',
  'api:intercept',
  'network',
  'crypto',
  'vault',
  'biometry',
  'tauri',
  'storage',
  'events',
  'media',
  'background',
]);

const KNOWN_MOUNT_POINTS = new Set([
  'panel:tab',
  'panel:tab-content',
  'nav:top',
  'nav:item',
  'nav:bottom',
  'chat-list:header',
  'chat-item:leading',
  'chat-item:badge',
  'chat-item:trailing',
  'chat:header-leading',
  'chat:header-action',
  'chat:header-info',
  'chat:footer',
  'chat:background',
  'message:header',
  'message:footer',
  'message:decoration',
  'message:context-item',
  'input:action',
  'input:action-left',
  'input:action-right',
  'input:toolbar',
  'input:toolbar-action',
  'input:context-item',
  'attach:action',
  'sticker-panel:tab',
  'sticker-panel:tab-content',
  'call:action',
  'call:panel',
  'call:video-overlay',
  'story:action',
  'video-note:action',
  'settings:section',
  'settings:page',
  'sidebar:section',
  'notification:action',
  'advanced-settings:encryption',
  'advanced-settings:obfuscation',
  'global:style',
  'global:init',
  'global:overlay',
  'global:modal',
]);

const ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const MAX_FILE_BYTES = 131072;
const MAX_WASM_BYTES = 6 * 1024 * 1024;

export class PluginLoadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function validateManifest(manifest, files) {
  if (!manifest || typeof manifest !== 'object') {
    throw new PluginLoadError('MISSING_MANIFEST', 'manifest.json is missing or invalid');
  }

  if (!manifest.id || typeof manifest.id !== 'string' || !ID_REGEX.test(manifest.id)) {
    throw new PluginLoadError('INVALID_ID', 'Plugin id must match reverse.domain.style format');
  }

  if (!manifest.name || typeof manifest.name !== 'string') {
    throw new PluginLoadError('INVALID_MANIFEST', 'Plugin name is required');
  }

  if (!manifest.version || typeof manifest.version !== 'string') {
    throw new PluginLoadError('INVALID_MANIFEST', 'Plugin version is required');
  }

  if (!manifest.entry || typeof manifest.entry !== 'string') {
    throw new PluginLoadError('INVALID_MANIFEST', 'Plugin entry script path is required');
  }

  if (!files.has(manifest.entry)) {
    throw new PluginLoadError('MISSING_ENTRY_SCRIPT', `Entry script "${manifest.entry}" not found in archive`);
  }

  if (manifest.background !== undefined && manifest.background !== null) {
    if (typeof manifest.background !== 'string' || !files.has(manifest.background)) {
      throw new PluginLoadError('MISSING_BACKGROUND_SCRIPT', `Background script "${manifest.background}" not found in archive`);
    }
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.includes('background')) {
      throw new PluginLoadError('MISSING_PERMISSION', 'Background script requires "background" permission');
    }
  }

  const permissions = manifest.permissions || [];
  for (const perm of permissions) {
    if (!KNOWN_PERMISSIONS.has(perm)) {
      throw new PluginLoadError('UNKNOWN_PERMISSION', `Unknown permission: "${perm}"`);
    }
  }

  const styles = manifest.styles || [];
  for (const s of styles) {
    const path = typeof s === 'string' ? s : s.path;
    if (!files.has(path)) {
      throw new PluginLoadError('MISSING_FILE', `Style file "${path}" not found in archive`);
    }
  }

  const components = manifest.components || [];
  for (const c of components) {
    if (c.mountPoint && !KNOWN_MOUNT_POINTS.has(c.mountPoint)) {
      throw new PluginLoadError('UNKNOWN_MOUNT_POINT', `Unknown mount point: "${c.mountPoint}"`);
    }
  }

  if (manifest.updateUrl && (typeof manifest.updateUrl !== 'string' || !/^https?:\/\//i.test(manifest.updateUrl))) {
    throw new PluginLoadError('INVALID_MANIFEST', 'Plugin updateUrl must be a valid HTTP/HTTPS URL');
  }

  for (const [path, content] of files.entries()) {
    const isWasm = path.toLowerCase().endsWith('.wasm');
    const limit = isWasm ? MAX_WASM_BYTES : MAX_FILE_BYTES;
    let byteLen = content.length;
    if (isWasm && typeof content === 'string') {
      const prefix = 'data:application/wasm;base64,';
      const b64 = content.startsWith(prefix) ? content.slice(prefix.length) : content;
      const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
      byteLen = Math.floor((b64.length * 3) / 4) - padding;
    }
    if (byteLen > limit) {
      const limitLabel = isWasm ? '6 MB' : '128 KB';
      throw new PluginLoadError('SIZE_EXCEEDED', `File "${path}" exceeds ${limitLabel} limit`);
    }
  }

  return true;
}

export const PERMISSION_LABELS = {
  'ui:mount': 'Добавление элементов в интерфейс',
  'ui:style': 'Изменение стилей и оформления',
  'ui:portal': 'Открытие нативных экранов, шторок и сканера QR',
  'stores:read': 'Чтение сообщений, чатов и профиля',
  'stores:write': 'Изменение состояния приложения',
  'api:call': 'Выполнение запросов к API мессенджера',
  'api:intercept': 'Перехват и обработка входящих и исходящих сообщений',
  'network': 'Внешние сетевые запросы',
  'crypto': 'Пользовательские алгоритмы шифрования',
  'vault': 'Зашифрованное хранилище секретов аккаунта',
  'biometry': 'Подтверждение действий по биометрии / PIN',
  'tauri': 'Доступ к системным функциям устройства',
  'storage': 'Локальное сохранение данных на устройстве',
  'events': 'Отслеживание событий (сообщения, чаты)',
  'media': 'Обработка видео и аудио потоков',
  'background': 'Фоновая работа (пока процесс запущен) и доступ к входящим сообщениям',
};

export const CATEGORY_LABELS = {
  'function': 'Функция',
  'style': 'Стиль',
  'integration': 'Интеграция',
  'crypto': 'Шифрование',
};


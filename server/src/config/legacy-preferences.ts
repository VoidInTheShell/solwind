import type { ManagerStorage } from '../runtime/private-files.ts';
type Preferences = ReturnType<typeof defaultPreferences>;
import { fail, safeInteger, shape } from '../runtime/private-files.ts';

const widgets = ['status', 'connections', 'storage', 'system', 'activity', 'setup'];
const nav = ['overview', 'account', 'onebot', 'logs', 'settings'];
export function defaultPreferences() {
  return { appearance: { mode: 'system', accent: '#38bdf8', sidebarStyle: 'panel', density: 'cozy', radius: 12, scale: 1,
    fontSans: 'system', fontMono: 'system', reduceMotion: false, disableMotion: false, highContrast: false,
    background: { type: 'none', color: '#0b1220', gradient: 'aurora' }, timeFormat: '24h', pollInterval: 3000 },
  layout: { overviewWidgets: widgets.map(id => ({ id, visible: true })), navItems: nav.map(id => ({ id, visible: true })), defaultRoute: 'overview' },
  logs: { levels: ['info', 'warn', 'error'], maxLines: 1000, autoScroll: true, wrap: true },
  messageLogs: { autoRefresh: true, chat: true, other: true } };
}
function choice(value: unknown, values: string[]): string { if (typeof value !== "string" || !values.includes(value)) fail('invalid_preferences'); return value; }
function bool(value: unknown) { if (typeof value !== 'boolean') fail('invalid_preferences'); return value; }
function color(value: unknown) { if (typeof value !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(value)) fail('invalid_preferences'); return value; }
function items(value: unknown, known: string[]) {
  if (!Array.isArray(value) || value.length !== known.length) fail('invalid_preferences');
  const seen = new Set();
  return value.map(item => {
    const entry = shape(item, ['id', 'visible']);
    if (typeof entry.id !== "string" || !known.includes(entry.id) || seen.has(entry.id)) fail('invalid_preferences');
    seen.add(entry.id); return { id: entry.id, visible: bool(entry.visible) };
  });
}
export function validatePreferences(input: unknown) {
  const value = shape(input, ['appearance', 'layout', 'logs', 'messageLogs']);
  const d = defaultPreferences(), a = shape(value.appearance, Object.keys(d.appearance));
  const b = shape(a.background, ['type', 'color', 'gradient']);
  const l = shape(value.layout, ['overviewWidgets', 'navItems', 'defaultRoute']);
  const logs = shape(value.logs, ['levels', 'maxLines', 'autoScroll', 'wrap']);
  const messages = shape(value.messageLogs === undefined ? d.messageLogs : value.messageLogs, ['autoRefresh', 'chat', 'other']);
  if (typeof a.scale !== "number" || !Number.isFinite(a.scale) || a.scale < 0.9 || a.scale > 1.2) fail('invalid_preferences');
  if (!Array.isArray(logs.levels) || !logs.levels.length || logs.levels.length > 4 || new Set(logs.levels).size !== logs.levels.length) fail('invalid_preferences');
  return { appearance: { mode: choice(a.mode, ['light', 'dark', 'system']), accent: color(a.accent),
    sidebarStyle: choice(a.sidebarStyle, ['panel', 'follow', 'accent']), density: choice(a.density, ['cozy', 'compact']),
    radius: safeInteger(a.radius, 0, 24), scale: a.scale, fontSans: choice(a.fontSans, ['system', 'inter', 'serif']),
    fontMono: choice(a.fontMono, ['system', 'mono']), reduceMotion: bool(a.reduceMotion), disableMotion: bool(a.disableMotion), highContrast: bool(a.highContrast),
    background: { type: choice(b.type, ['none', 'solid', 'gradient']), color: color(b.color), gradient: choice(b.gradient, ['aurora', 'ocean', 'dusk']) },
    timeFormat: choice(a.timeFormat, ['12h', '24h']), pollInterval: safeInteger(a.pollInterval, 0, 60000) },
  layout: { overviewWidgets: items(l.overviewWidgets, widgets), navItems: items(l.navItems, nav), defaultRoute: choice(l.defaultRoute, nav) },
  logs: { levels: logs.levels.map(level => choice(level, ['debug', 'info', 'warn', 'error'])), maxLines: safeInteger(logs.maxLines, 100, 5000), autoScroll: bool(logs.autoScroll), wrap: bool(logs.wrap) },
  messageLogs: { autoRefresh: bool(messages.autoRefresh), chat: bool(messages.chat), other: bool(messages.other) } };
}
export class ManagerPreferences {
  storage: ManagerStorage; record: { version: number; revision: number; preferences: Preferences };
  constructor(storage: ManagerStorage) {
    this.storage = storage;
    this.record = storage.read('preferences.json', { version: 1, revision: 0, preferences: defaultPreferences() });
    if (this.record.version !== 1 || !Number.isSafeInteger(this.record.revision) || this.record.revision < 0) fail('corrupt_storage', 503);
    this.record.preferences = validatePreferences(this.record.preferences);
  }
  get() { return { revision: this.record.revision, preferences: structuredClone(this.record.preferences) }; }
  save(revision: unknown, value: unknown) {
    if (revision !== this.record.revision) fail('revision_conflict', 409);
    const preferences = validatePreferences(value);
    const record = { version: 1, revision: safeInteger(revision, 0, Number.MAX_SAFE_INTEGER - 1) + 1, preferences };
    this.storage.write('preferences.json', record); this.record = record;
    return { saved: true, ...this.get() };
  }
}

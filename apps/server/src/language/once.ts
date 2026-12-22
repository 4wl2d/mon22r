import type { Setting } from "./setting.js";

/** A line is looked at from several sides while a message is cut, so what was found in it is kept until the end. */
export function once<T extends object | boolean>(
  read: (text: string, setting: Setting) => T,
): (text: string, setting: Setting) => T {
  const known = new WeakMap<Setting, Map<string, T>>();
  return (text, setting) => {
    const texts = known.get(setting) ?? new Map<string, T>();
    known.set(setting, texts);
    const found = texts.get(text) ?? read(text, setting);
    texts.set(text, found);
    return found;
  };
}

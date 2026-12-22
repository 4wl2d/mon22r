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

/** As many characters as a few of the longest messages have. */
const REMEMBERED = 20_000;

/** The same words come up all over a message, so what one gives is kept, and forgotten once there is a lot of it. */
export function remember<T>(read: (text: string) => T): (text: string) => T {
  const known = new Map<string, { readonly value: T }>();
  let length = 0;
  return (text) => {
    const found = known.get(text);
    if (found !== undefined) return found.value;
    const value = read(text);
    if (length > REMEMBERED) {
      known.clear();
      length = 0;
    }
    known.set(text, { value });
    length += text.length;
    return value;
  };
}

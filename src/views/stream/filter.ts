// The stream filter's query: terms separated by spaces, all of which an event has to match.
//
// - `parfait` matches the text anywhere in the event's JSON.
// - `via:parfait*` matches a field's value, with `*` for any run of characters. The field is
//   found at any depth, so `via` finds `commit.record.via`, and `reply.parent.uri` finds that
//   path wherever it ends. An array matches when any of its items does, e.g. `langs:en`.
// - `via:*` matches any event where the field is set.
// - Quotes keep spaces in a term: `via:"Parfait Web"`, or `"good morning"`.
//
// Values and text ignore case; field names don't, as JSON's don't. DIDs and URIs have colons of
// their own, so they're searched as text.

/** An event's text for text terms to search, built once per event. */
const searchTexts = new WeakMap<object, string>();
const searchTextOf = (record: any) => {
  let text = searchTexts.get(record);
  if (text === undefined) {
    try {
      text = JSON.stringify(record).toLowerCase();
    } catch {
      text = "";
    }
    searchTexts.set(record, text);
  }
  return text;
};

const FIELD_PATH = /^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*$/;

/** A term that's plainly a value with colons in it, rather than `field:value`. */
const isColonValue = (term: string) =>
  /^did:[a-z]+:/i.test(term) || /^at:/i.test(term) || term.includes("://");

const globToRegExp = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "is",
  );

/** Whether a field at the end of `path` holds a value matching `test`, anywhere in the event. */
const hasField = (
  event: unknown,
  keys: string[],
  test: (value: unknown) => boolean,
  path: string[] = [],
): boolean => {
  if (event === null || typeof event !== "object" || ArrayBuffer.isView(event)) return false;
  // Arrays don't add to the path, so a field's items are checked as the field.
  if (Array.isArray(event)) {
    return event.some(
      (item) =>
        (endsWith(path, keys) && test(item)) ||
        // An item's own fields, e.g. `features.uri` inside `facets`.
        hasField(item, keys, test, path),
    );
  }
  for (const [key, value] of Object.entries(event)) {
    const next = [...path, key];
    if (endsWith(next, keys) && test(value)) return true;
    if (hasField(value, keys, test, next)) return true;
  }
  return false;
};

const endsWith = (path: string[], keys: string[]) =>
  path.length >= keys.length && keys.every((key, i) => path[path.length - keys.length + i] === key);

const fieldTest = (pattern: string) => {
  // Any value at all, as the field being there is what's asked.
  if (pattern === "" || pattern === "*") return (value: unknown) => value != null;
  const regex = globToRegExp(pattern);
  return (value: unknown) =>
    (typeof value === "string" || typeof value === "number" || typeof value === "boolean") &&
    regex.test(String(value));
};

/** Whether a term written with quotes around the whole thing, e.g. `"via":"parfait`, is JSON text. */
const looksLikeJson = (raw: string) => /^"[^"]*":/.test(raw);

/** Compiles a query into a test for events, or undefined when it's empty. */
export const compileStreamFilter = (query: string): ((event: any) => boolean) | undefined => {
  // Terms split on spaces outside quotes; the quotes themselves are dropped.
  const rawTerms = query.match(/(?:[^\s"]+|"[^"]*"?)+/g) ?? [];
  const tests = rawTerms.flatMap((raw): ((event: any) => boolean)[] => {
    const term = raw.replace(/"/g, "");
    if (!term) return [];
    const colon = term.indexOf(":");
    const path = term.slice(0, colon);
    if (colon > 0 && FIELD_PATH.test(path) && !isColonValue(term) && !looksLikeJson(raw)) {
      const keys = path.split(".");
      const test = fieldTest(term.slice(colon + 1));
      return [(event) => hasField(event, keys, test)];
    }
    // JSON-ish terms are searched as written, quotes and all.
    const text = (looksLikeJson(raw) ? raw : term).toLowerCase();
    return [(event) => searchTextOf(event).includes(text)];
  });
  if (tests.length === 0) return undefined;
  return (event) => tests.every((test) => test(event));
};

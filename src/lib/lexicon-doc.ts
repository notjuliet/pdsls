import { lexLang, lexUserType, type LexiconDoc } from "@atcute/lexicon-doc";
import { isDid, isNsid, isRecordKey } from "@atcute/lexicons/syntax";
import * as v from "valibot";

// Spaces add to lexicons in two ways @atcute/lexicon-doc doesn't know yet: a `space` definition,
// which declares a space type, and the `space-ref` string format, for a reference to a space.

/** `at:space/{authority}/{type}/{skey}`, a reference to a space. */
export const isSpaceRef = (value: string) => {
  const parts = /^at:space\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(value);
  return !!parts && isDid(parts[1]) && isNsid(parts[2]) && isRecordKey(parts[3]);
};

/** `at:space/{authority}/{type}/{skey}/{repo}/{collection}/{rkey}`, a record in a space. */
const isSpaceRecordUri = (value: string) => {
  const parts = /^(at:space\/[^/]+\/[^/]+\/[^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(value);
  return (
    !!parts && isSpaceRef(parts[1]) && isDid(parts[2]) && isNsid(parts[3]) && isRecordKey(parts[4])
  );
};

/**
 * A space URI, which the `at-uri` format allows as well as `at://` ones: a space, or a record in
 * one. @atcute/lexicons only knows `at://`.
 */
export const isSpaceUri = (value: string) => isSpaceRef(value) || isSpaceRecordUri(value);

const nsid = v.custom<string>(
  (input) => typeof input === "string" && isNsid(input),
  "invalid NSID",
);

/** A space type declaration, which is only ever a lexicon's main definition. */
const lexSpace = v.looseObject({
  type: v.literal("space"),
  description: v.optional(v.string()),
  key: v.string(),
  title: v.optional(v.string()),
  "title:lang": v.optional(lexLang),
  collections: v.array(nsid),
});

/** @atcute/lexicon-doc's lexiconDoc, with space definitions allowed too. */
const lexiconDoc = v.pipe(
  v.looseObject({
    lexicon: v.literal(1),
    id: nsid,
    revision: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    description: v.optional(v.string()),
    // Chosen by type, so a malformed space definition is reported as one, rather than as
    // matching none of the types.
    defs: v.record(
      v.string(),
      v.lazy((def) =>
        def !== null && typeof def === "object" && "type" in def && def.type === "space"
          ? lexSpace
          : lexUserType,
      ),
    ),
  }),
  v.check(
    (doc) =>
      Object.entries(doc.defs).every(([name, def]) => def.type !== "space" || name === "main"),
    "a space definition must be the main definition",
  ),
);

/**
 * A copy with each `space-ref` format left off, as @atcute/lexicon-doc only accepts the formats
 * it knows. Such a field is still a string, so the rest of it is checked as before.
 */
const withoutSpaceRefFormats = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutSpaceRefFormats);
  if (value === null || typeof value !== "object") return value;

  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "format" && item === "space-ref") continue;
    copy[key] = withoutSpaceRefFormats(item);
  }
  return copy;
};

export const safeParseLexiconDoc = (value: unknown) =>
  v.safeParse(lexiconDoc, withoutSpaceRefFormats(value));

/**
 * Checks a lexicon document as @atcute/lexicon-doc does, but allowing spaces. Returns the
 * document as given, so a `space-ref` field keeps its format: the record validator checks it as
 * any string, as it does every format it doesn't know.
 */
export const parseLexiconDoc = (value: unknown): LexiconDoc => {
  const result = safeParseLexiconDoc(value);
  if (!result.success) throw new Error(result.issues[0]?.message ?? "Invalid Lexicon document");
  return value as LexiconDoc;
};

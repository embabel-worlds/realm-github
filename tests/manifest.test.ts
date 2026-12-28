/**
 * `dist/manifest.json` is written by hand and names every method the realm offers. These tests hold
 * it to the classes in `wasm/`, so a method can't be added, renamed or dropped in one alone, and each
 * class stays exported under the name the host looks it up by.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import * as handlers from "../wasm/handlers";
import { Entity } from "./realm-types";

interface Entry { namespace: string; name: string; onType: string; className: string }

const { entries } = JSON.parse(readFileSync(new URL("../dist/manifest.json", import.meta.url), "utf8")) as { entries: Entry[] };
const classes = Object.values(handlers);

/** What a TypeScript `private` member leaves no trace of at run time. */
const PRIVATE = new Set(["constructor", "api"]);

/** The methods the class and its bases define, down to the host's own `Entity`. */
function methodsOf(type: { prototype: Entity }): string[] {
  const names = new Set<string>();
  for (let proto = type.prototype; proto !== Entity.prototype; proto = Object.getPrototypeOf(proto)) {
    Object.getOwnPropertyNames(proto).filter((name) => !PRIVATE.has(name)).forEach((name) => names.add(name));
  }
  return [...names];
}

describe("dist/manifest.json", () => {
  it.each(classes.map((type) => [type.name, type] as const))("lists every method of %s, and no other", (name, type) => {
    const listed = entries.filter((entry) => entry.namespace === name.toLowerCase()).map((entry) => entry.name);
    expect(listed.sort()).toEqual([...methodsOf(type), "neighbors"].sort());
  });

  it("names a class whose exported subclass has the entry's namespace as its lower-case name", () => {
    for (const { namespace, onType, className } of entries) {
      const type = classes.find(({ name }) => name.toLowerCase() === namespace);
      expect(type, namespace).toBeDefined();
      expect(Object.getPrototypeOf(type).name).toBe(className);
      expect(onType).toBe(className);
    }
  });

  // The manifest builder writes {"type":"undefined"} for a type it can't describe (an optional
  // boolean is one), and nothing else notices.
  it("uses only JSON Schema types", () => {
    const schemaTypes = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const typesIn = (node: any, at: string): { at: string; type: unknown }[] => {
      if (Array.isArray(node)) return node.flatMap((item, i) => typesIn(item, `${at}[${i}]`));
      if (typeof node !== "object" || node === null) return [];
      const here = "type" in node && typeof node.type !== "object" ? [{ at, type: node.type }] : [];
      return [...here, ...Object.entries(node).flatMap(([k, v]) => typesIn(v, `${at}.${k}`))];
    };
    const bad = (entries as any[]).flatMap((e) => [
      ...typesIn(e.inputSchema, `${e.namespace}.${e.name}.input`),
      ...typesIn(e.outputSchema, `${e.namespace}.${e.name}.output`),
    ]).filter((t) => !schemaTypes.has(t.type as string));
    expect(bad).toEqual([]);
  });

  it("advertises one array of names for the verbs that take a list", () => {
    const listVerbs = ["issue.addLabels", "issue.assign", "pull_request.addLabels", "pull_request.assign", "pull_request.requestReviewers"];
    for (const verb of listVerbs) {
      const entry = (entries as any[]).find((e) => `${e.namespace}.${e.name}` === verb);
      expect(entry?.inputSchema, verb).toEqual({ type: "array", items: { type: "string" } });
    }
  });
});
